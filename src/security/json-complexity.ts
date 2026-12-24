import { WorkspaceError } from "../errors/workspace-error.js";

/**
 * Default JSON complexity limits derived from verified upstream PH0MBER Gen2 schemas:
 * - Deepest schema path in investigation.schema.json is ~7 levels (ai.sections[].blocks[].rows[].cells[]);
 *   maxDepth = 32 leaves ample room for subject.custom/metadata and API snapshot payloads.
 * - portrait.data_url permits up to 1,500,000 base64 characters; maxStringLength = 1,600,000 accommodates it.
 * - Upstream section/block/row/subject array caps are 12–200 items; maxArrayLength = 5,000 supports large
 *   findings/sources/evidence/usage logs and paginated API snapshots while preventing pathological shapes.
 */
export interface JsonComplexityLimits {
  readonly maxDepth: number;
  readonly maxNodes: number;
  readonly maxArrayLength: number;
  readonly maxObjectKeys: number;
  readonly maxStringLength: number;
}

export const DEFAULT_JSON_COMPLEXITY_LIMITS: JsonComplexityLimits = Object.freeze({
  maxDepth: 32,
  maxNodes: 50_000,
  maxArrayLength: 5_000,
  maxObjectKeys: 500,
  maxStringLength: 1_600_000,
});

export const MAX_CONFIGURABLE_DEPTH = 64;
export const MAX_CONFIGURABLE_NODES = 200_000;
export const MAX_CONFIGURABLE_ARRAY_LENGTH = 50_000;
export const MAX_CONFIGURABLE_OBJECT_KEYS = 5_000;
export const MAX_CONFIGURABLE_STRING_LENGTH = 4 * 1024 * 1024;

interface StackFrame {
  readonly value: unknown;
  readonly depth: number;
  readonly isExit: boolean;
}

export function isPlainJsonObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertPositiveSafeInt(value: number, upperBound: number): void {
  if (!Number.isSafeInteger(value) || value < 1 || value > upperBound) {
    throw new WorkspaceError(
      "INVALID_CONFIGURATION",
      "JSON complexity limit is outside the allowed range.",
    );
  }
}

export function resolveJsonComplexityLimits(
  overrides: Partial<JsonComplexityLimits> = {},
): JsonComplexityLimits {
  const limits: JsonComplexityLimits = {
    maxDepth: overrides.maxDepth ?? DEFAULT_JSON_COMPLEXITY_LIMITS.maxDepth,
    maxNodes: overrides.maxNodes ?? DEFAULT_JSON_COMPLEXITY_LIMITS.maxNodes,
    maxArrayLength: overrides.maxArrayLength ?? DEFAULT_JSON_COMPLEXITY_LIMITS.maxArrayLength,
    maxObjectKeys: overrides.maxObjectKeys ?? DEFAULT_JSON_COMPLEXITY_LIMITS.maxObjectKeys,
    maxStringLength: overrides.maxStringLength ?? DEFAULT_JSON_COMPLEXITY_LIMITS.maxStringLength,
  };

  assertPositiveSafeInt(limits.maxDepth, MAX_CONFIGURABLE_DEPTH);
  assertPositiveSafeInt(limits.maxNodes, MAX_CONFIGURABLE_NODES);
  assertPositiveSafeInt(limits.maxArrayLength, MAX_CONFIGURABLE_ARRAY_LENGTH);
  assertPositiveSafeInt(limits.maxObjectKeys, MAX_CONFIGURABLE_OBJECT_KEYS);
  assertPositiveSafeInt(limits.maxStringLength, MAX_CONFIGURABLE_STRING_LENGTH);

  return Object.freeze(limits);
}

/**
 * Shared iterative JSON structure and complexity validator.
 * `allowUndefined` is enabled only by `canonicalJSON()` to mirror upstream
 * PH0MBER `src/core/trust.ts` semantics for programmatic objects with optional fields.
 */
export function assertJsonComplexity(
  root: unknown,
  limits: JsonComplexityLimits = DEFAULT_JSON_COMPLEXITY_LIMITS,
  options: { readonly allowUndefined?: boolean } = {},
): void {
  const allowUndefined = options.allowUndefined === true;
  const stack: StackFrame[] = [{ value: root, depth: 0, isExit: false }];
  const activeAncestors = new Set<object>();
  let nodeCount = 0;

  while (stack.length > 0) {
    const frame = stack.pop()!;

    if (frame.isExit) {
      if (typeof frame.value === "object" && frame.value !== null) {
        activeAncestors.delete(frame.value);
      }
      continue;
    }

    nodeCount += 1;
    if (nodeCount > limits.maxNodes) {
      throw new WorkspaceError(
        "DOCUMENT_TOO_COMPLEX",
        "Document exceeds the maximum permitted node count.",
      );
    }

    const { value, depth } = frame;

    if (value === null || typeof value === "boolean" || (allowUndefined && value === undefined)) {
      continue;
    }

    if (typeof value === "number") {
      if (!Number.isFinite(value)) {
        throw new WorkspaceError(
          "INVALID_DOCUMENT_STRUCTURE",
          "Document contains a non-finite numeric value.",
        );
      }
      continue;
    }

    if (typeof value === "string") {
      if (value.length > limits.maxStringLength) {
        throw new WorkspaceError(
          "DOCUMENT_TOO_COMPLEX",
          "Document contains a string exceeding the maximum permitted length.",
        );
      }
      continue;
    }

    if (typeof value !== "object") {
      throw new WorkspaceError(
        "INVALID_DOCUMENT_STRUCTURE",
        "Document contains an unsupported non-JSON value.",
      );
    }

    if (depth > limits.maxDepth) {
      throw new WorkspaceError(
        "DOCUMENT_TOO_COMPLEX",
        "Document exceeds the maximum permitted nesting depth.",
      );
    }

    if (activeAncestors.has(value)) {
      throw new WorkspaceError(
        "INVALID_DOCUMENT_STRUCTURE",
        "Document contains a circular reference.",
      );
    }

    if (Array.isArray(value)) {
      if (value.length > limits.maxArrayLength) {
        throw new WorkspaceError(
          "DOCUMENT_TOO_COMPLEX",
          "Document contains an array exceeding the maximum permitted length.",
        );
      }
      activeAncestors.add(value);
      stack.push({ value, depth, isExit: true });
      // Push in reverse so traversal remains deterministic left-to-right.
      for (let i = value.length - 1; i >= 0; i -= 1) {
        stack.push({ value: value[i], depth: depth + 1, isExit: false });
      }
      continue;
    }

    if (!isPlainJsonObject(value)) {
      throw new WorkspaceError(
        "INVALID_DOCUMENT_STRUCTURE",
        "Document contains a non-plain object value.",
      );
    }

    const keys = Object.keys(value);
    if (keys.length > limits.maxObjectKeys) {
      throw new WorkspaceError(
        "DOCUMENT_TOO_COMPLEX",
        "Document contains an object exceeding the maximum permitted property count.",
      );
    }

    activeAncestors.add(value);
    stack.push({ value, depth, isExit: true });
    for (let i = keys.length - 1; i >= 0; i -= 1) {
      const key = keys[i]!;
      if (key.length > limits.maxStringLength) {
        throw new WorkspaceError(
          "DOCUMENT_TOO_COMPLEX",
          "Document contains an object key exceeding the maximum permitted length.",
        );
      }
      stack.push({ value: value[key], depth: depth + 1, isExit: false });
    }
  }
}
