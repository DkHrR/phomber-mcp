export const WORKSPACE_ERROR_CODES = [
  "INVALID_CONFIGURATION",
  "WORKSPACE_NOT_FOUND",
  "INVALID_REPORT_ID",
  "INVALID_CONTENT_HASH",
  "PATH_NOT_ALLOWED",
  "UNSAFE_FILE_TYPE",
  "REPORT_NOT_FOUND",
  "FILE_TOO_LARGE",
  "INVALID_ENCODING",
  "INVALID_JSON",
  "PERMISSION_DENIED",
  "FILE_CHANGED",
  "READ_FAILED",
  "UNSUPPORTED_SCHEMA_VERSION",
  "SCHEMA_VALIDATION_FAILED",
  "INTEGRITY_MISMATCH",
  "REPORT_ID_MISMATCH",
  "DOCUMENT_TOO_COMPLEX",
  "INVALID_DOCUMENT_STRUCTURE",
] as const;

export type WorkspaceErrorCode = (typeof WORKSPACE_ERROR_CODES)[number];

const RETRYABLE_CODES: ReadonlySet<WorkspaceErrorCode> = new Set(["FILE_CHANGED", "READ_FAILED"]);

export interface SerializedWorkspaceError {
  readonly code: WorkspaceErrorCode;
  readonly message: string;
  readonly retryable: boolean;
}

/**
 * Structured, transport-independent error for read-only workspace operations.
 * Callers must pass only static, sanitized messages (never host paths, raw OS
 * messages, credentials, or report contents).
 */
export class WorkspaceError extends Error {
  readonly code: WorkspaceErrorCode;
  readonly retryable: boolean;

  constructor(code: WorkspaceErrorCode, message: string, options?: { retryable?: boolean }) {
    super(message);
    this.name = "WorkspaceError";
    this.code = code;
    this.retryable = options?.retryable ?? RETRYABLE_CODES.has(code);
  }

  toJSON(): SerializedWorkspaceError {
    return {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
    };
  }
}

export function isWorkspaceError(value: unknown): value is WorkspaceError {
  return value instanceof WorkspaceError;
}
