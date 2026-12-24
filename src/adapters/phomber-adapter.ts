import { assertContentHash, contentHash } from "../domain/integrity.js";
import {
  JsonValueSchema,
  validateInvestigationDocument,
  type Investigation,
  type JsonValue,
} from "../domain/schemas/index.js";
import { WorkspaceError } from "../errors/workspace-error.js";
import {
  DEFAULT_JSON_COMPLEXITY_LIMITS,
  assertJsonComplexity,
  isPlainJsonObject,
  resolveJsonComplexityLimits,
  type JsonComplexityLimits,
} from "../security/json-complexity.js";
import { validateContentHash, validateReportId } from "../workspace/path-containment.js";

/**
 * Narrow port consumed by `PhomberDataAdapter` so the validated adapter has
 * zero direct filesystem imports and stays cleanly testable via injection.
 */
export interface WorkspaceReaderPort {
  listReportIds(): Promise<readonly string[]>;
  listRevisionHashes?(reportId: string): Promise<readonly string[]>;
  readInvestigation(reportId: string): Promise<unknown>;
  readRevision(reportId: string, revisionHash: string): Promise<unknown>;
  readSnapshot(reportId: string, snapshotHash: string): Promise<unknown>;
}

export interface ValidatedInvestigation {
  readonly reportId: string;
  readonly contentHash: string;
  readonly document: Investigation;
}

export interface ValidatedRevision {
  readonly reportId: string;
  readonly revisionHash: string;
  readonly document: Investigation;
}

export interface ValidatedSnapshot {
  readonly reportId: string;
  readonly snapshotHash: string;
  readonly payload: JsonValue;
}

export interface PhomberAdapterOptions {
  readonly complexityLimits?: Partial<JsonComplexityLimits>;
}

/**
 * Iteratively deep-clones and freezes a plain JSON structure so consumers
 * cannot mutate returned data or original parser outputs, without risking
 * call-stack exhaustion on deep structures.
 */
function deepFreezeClone<T>(root: T): T {
  const cloneNode = (value: unknown): unknown => {
    if (value === null || typeof value !== "object") {
      return value;
    }
    if (Array.isArray(value)) {
      return new Array<unknown>(value.length);
    }
    return {};
  };

  const rootClone = cloneNode(root);
  if (rootClone === null || typeof rootClone !== "object") {
    return root;
  }

  interface CopyFrame {
    readonly source: object;
    readonly target: object;
    readonly isExit: boolean;
  }

  const stack: CopyFrame[] = [{ source: root as object, target: rootClone, isExit: false }];

  while (stack.length > 0) {
    const frame = stack.pop()!;
    if (frame.isExit) {
      Object.freeze(frame.target);
      continue;
    }

    stack.push({ source: frame.source, target: frame.target, isExit: true });

    if (Array.isArray(frame.source) && Array.isArray(frame.target)) {
      for (let i = 0; i < frame.source.length; i += 1) {
        const item: unknown = frame.source[i];
        const cloned = cloneNode(item);
        frame.target[i] = cloned;
        if (
          item !== null &&
          typeof item === "object" &&
          cloned !== null &&
          typeof cloned === "object"
        ) {
          stack.push({ source: item, target: cloned, isExit: false });
        }
      }
      continue;
    }

    const srcRecord = frame.source as Record<string, unknown>;
    const tgtRecord = frame.target as Record<string, unknown>;
    for (const [key, item] of Object.entries(srcRecord)) {
      if (item === undefined) {
        continue;
      }
      const cloned = cloneNode(item);
      Object.defineProperty(tgtRecord, key, {
        value: cloned,
        writable: false,
        enumerable: true,
        configurable: false,
      });
      if (
        item !== null &&
        typeof item === "object" &&
        cloned !== null &&
        typeof cloned === "object"
      ) {
        stack.push({ source: item, target: cloned, isExit: false });
      }
    }
  }

  return rootClone as T;
}

/**
 * Validated, strictly read-only domain adapter over a `WorkspaceReaderPort`.
 *
 * Pipeline per document:
 * 1. Validate caller-supplied identifiers.
 * 2. Read raw `unknown` JSON via the Phase 3A secure workspace reader.
 * 3. Enforce iterative JSON complexity bounds before recursion.
 * 4. Verify SHA-256 content integrity on original raw JSON (revisions & snapshots),
 *    or compute the SHA-256 digest of original raw JSON (current investigations).
 * 5. Validate schema version, document ID match, Zod schema, and referential integrity.
 * 6. Return deeply frozen, strongly typed domain objects.
 */
export class PhomberDataAdapter {
  private readonly reader: WorkspaceReaderPort;
  private readonly complexityLimits: JsonComplexityLimits;

  constructor(reader: WorkspaceReaderPort, options: PhomberAdapterOptions = {}) {
    this.reader = reader;
    this.complexityLimits = options.complexityLimits
      ? resolveJsonComplexityLimits(options.complexityLimits)
      : DEFAULT_JSON_COMPLEXITY_LIMITS;
  }

  async listReportIds(): Promise<readonly string[]> {
    const ids = await this.reader.listReportIds();
    return Object.freeze(ids.map((id) => validateReportId(id)));
  }

  async listRevisionHashes(reportId: string): Promise<readonly string[]> {
    const validId = validateReportId(reportId);
    if (this.reader.listRevisionHashes === undefined) {
      return Object.freeze([]);
    }
    const hashes = await this.reader.listRevisionHashes(validId);
    return Object.freeze(hashes.map((hash) => validateContentHash(hash)));
  }

  async getInvestigation(reportId: string): Promise<ValidatedInvestigation> {
    const validId = validateReportId(reportId);
    const raw = await this.reader.readInvestigation(validId);
    assertJsonComplexity(raw, this.complexityLimits);
    if (!isPlainJsonObject(raw)) {
      throw new WorkspaceError(
        "INVALID_DOCUMENT_STRUCTURE",
        "Investigation document must be a JSON object.",
      );
    }
    const rawHash = contentHash(raw, this.complexityLimits);
    const document = validateInvestigationDocument(raw, validId);
    return Object.freeze({
      reportId: validId,
      contentHash: rawHash,
      document: deepFreezeClone(document),
    });
  }

  async getRevision(reportId: string, revisionHash: string): Promise<ValidatedRevision> {
    const validId = validateReportId(reportId);
    const validHash = validateContentHash(revisionHash);
    const raw = await this.reader.readRevision(validId, validHash);
    assertJsonComplexity(raw, this.complexityLimits);
    // Verify hash strictly against original parsed content before any schema parsing.
    const verifiedHash = assertContentHash(raw, validHash, this.complexityLimits);
    const document = validateInvestigationDocument(raw, validId);
    return Object.freeze({
      reportId: validId,
      revisionHash: verifiedHash,
      document: deepFreezeClone(document),
    });
  }

  async getSnapshot(reportId: string, snapshotHash: string): Promise<ValidatedSnapshot> {
    const validId = validateReportId(reportId);
    const validHash = validateContentHash(snapshotHash);
    const raw = await this.reader.readSnapshot(validId, validHash);
    assertJsonComplexity(raw, this.complexityLimits);
    // Upstream `preserveSource()` persists arbitrary sanitized JSON (no schema_version or id).
    const verifiedHash = assertContentHash(raw, validHash, this.complexityLimits);
    const parsed = JsonValueSchema.safeParse(raw);
    if (!parsed.success) {
      throw new WorkspaceError("INVALID_DOCUMENT_STRUCTURE", "Snapshot payload is not valid JSON.");
    }
    return Object.freeze({
      reportId: validId,
      snapshotHash: verifiedHash,
      payload: deepFreezeClone(parsed.data),
    });
  }
}

export function createPhomberAdapter(
  reader: WorkspaceReaderPort,
  options: PhomberAdapterOptions = {},
): PhomberDataAdapter {
  return new PhomberDataAdapter(reader, options);
}
