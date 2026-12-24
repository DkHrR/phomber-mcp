import { createHash } from "node:crypto";
import { WorkspaceError } from "../errors/workspace-error.js";
import {
  DEFAULT_JSON_COMPLEXITY_LIMITS,
  assertJsonComplexity,
  isPlainJsonObject,
  type JsonComplexityLimits,
} from "../security/json-complexity.js";
import { validateContentHash } from "../workspace/path-containment.js";

/**
 * Upstream PH0MBER reference commit: 94ffbeb72d2efaefc476fe7f13d167f981d26a1b
 * Source: src/core/trust.ts:5-17, 36-44
 *
 * Content hashes verify local retention consistency only; they do NOT establish
 * external timestamps, source authenticity, identity ownership, or factual truth.
 */

export interface FingerprintFindingInput {
  readonly id: string;
  readonly category: string;
  readonly field: string;
  readonly value: string;
  readonly identity: string;
  readonly status: string;
  readonly source_ids: readonly string[];
}

export interface FingerprintInvestigationInput {
  readonly input: {
    readonly subject: unknown;
  };
  readonly evidence: readonly { readonly finding_id: string }[];
  readonly sources: readonly { readonly id: string }[];
}

type SerializeTask =
  | { readonly kind: "value"; readonly value: unknown; readonly inArray: boolean }
  | { readonly kind: "literal"; readonly text: string };

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Iterative canonical JSON serializer matching upstream PH0MBER `canonicalJSON`:
 * - Object keys sorted by UTF-16 code unit order (`a < b ? -1 : a > b ? 1 : 0`).
 * - Object properties whose value is `undefined` are omitted.
 * - Array ordering is preserved; `undefined` array elements serialize as `null`.
 * - Compact output with zero extra whitespace (exact `JSON.stringify` semantics).
 * - Own-key iteration safely handles keys such as `"__proto__"` without mutating prototypes.
 */
export function canonicalJSON(
  value: unknown,
  limits: JsonComplexityLimits = DEFAULT_JSON_COMPLEXITY_LIMITS,
): string {
  assertJsonComplexity(value, limits, { allowUndefined: true });

  const parts: string[] = [];
  const stack: SerializeTask[] = [{ kind: "value", value, inArray: false }];

  while (stack.length > 0) {
    const task = stack.pop()!;

    if (task.kind === "literal") {
      parts.push(task.text);
      continue;
    }

    const current = task.value;

    if (current === undefined) {
      if (task.inArray) {
        parts.push("null");
      }
      continue;
    }

    if (
      current === null ||
      typeof current === "boolean" ||
      typeof current === "number" ||
      typeof current === "string"
    ) {
      parts.push(JSON.stringify(current));
      continue;
    }

    if (Array.isArray(current)) {
      stack.push({ kind: "literal", text: "]" });
      for (let i = current.length - 1; i >= 0; i -= 1) {
        stack.push({ kind: "value", value: current[i], inArray: true });
        if (i > 0) {
          stack.push({ kind: "literal", text: "," });
        }
      }
      parts.push("[");
      continue;
    }

    if (!isPlainJsonObject(current)) {
      throw new WorkspaceError(
        "INVALID_DOCUMENT_STRUCTURE",
        "Document contains a non-plain object value.",
      );
    }

    const entries = Object.entries(current)
      .filter(([, entryValue]) => entryValue !== undefined)
      .sort(([a], [b]) => compareCodeUnits(a, b));

    stack.push({ kind: "literal", text: "}" });
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const [key, entryValue] = entries[i]!;
      stack.push({ kind: "value", value: entryValue, inArray: false });
      stack.push({ kind: "literal", text: `${JSON.stringify(key)}:` });
      if (i > 0) {
        stack.push({ kind: "literal", text: "," });
      }
    }
    parts.push("{");
  }

  return parts.join("");
}

/**
 * Computes the lowercase hex SHA-256 digest of `canonicalJSON(value)`.
 * Matches upstream `contentHash` in `src/core/trust.ts:16-17`.
 */
export function contentHash(
  value: unknown,
  limits: JsonComplexityLimits = DEFAULT_JSON_COMPLEXITY_LIMITS,
): string {
  const canonical = canonicalJSON(value, limits);
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

/**
 * Computes the evidence-bound finding fingerprint matching upstream
 * `findingFingerprint()` in `src/core/trust.ts:36-44`.
 */
export function findingFingerprint(
  inv: FingerprintInvestigationInput,
  finding: FingerprintFindingInput,
  limits: JsonComplexityLimits = DEFAULT_JSON_COMPLEXITY_LIMITS,
): string {
  return contentHash(
    {
      subject: inv.input.subject,
      finding: {
        id: finding.id,
        category: finding.category,
        field: finding.field,
        value: finding.value,
        identity: finding.identity,
        status: finding.status,
      },
      evidence: inv.evidence.filter((entry) => entry.finding_id === finding.id),
      sources: inv.sources.filter((source) => finding.source_ids.includes(source.id)),
    },
    limits,
  );
}

/**
 * Strictly verifies that a raw parsed JSON value matches the expected SHA-256
 * content hash BEFORE any schema stripping or transformation.
 */
export function assertContentHash(
  rawValue: unknown,
  expectedHash: string,
  limits: JsonComplexityLimits = DEFAULT_JSON_COMPLEXITY_LIMITS,
): string {
  const validExpected = validateContentHash(expectedHash);
  assertJsonComplexity(rawValue, limits);
  const actualHash = contentHash(rawValue, limits);
  if (actualHash !== validExpected) {
    throw new WorkspaceError(
      "INTEGRITY_MISMATCH",
      "Document content does not match the expected SHA-256 digest.",
    );
  }
  return actualHash;
}
