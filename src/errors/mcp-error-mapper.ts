import type { ToolErrorResult } from "@modelcontextprotocol/server";
import {
  WORKSPACE_ERROR_CODES,
  isWorkspaceError,
  type WorkspaceErrorCode,
} from "./workspace-error.js";

/**
 * Exhaustive application error codes surfaced inside sanitized MCP tool error results.
 * Protocol-level errors (unknown tool name, malformed JSON-RPC, invalid argument shape)
 * remain handled by the MCP SDK v2 protocol layer.
 */
export const MCP_TOOL_ERROR_CODES = [
  ...WORKSPACE_ERROR_CODES,
  "INVALID_INPUT",
  "INVALID_CURSOR",
  "RATE_LIMITED",
  "REQUEST_TIMEOUT",
  "RESPONSE_TOO_LARGE",
  "OUTPUT_VALIDATION_FAILED",
  "REQUEST_CANCELLED",
  "INTERNAL_ERROR",
] as const;

export type McpToolErrorCode = (typeof MCP_TOOL_ERROR_CODES)[number];

/**
 * Typed application-level MCP error for validation, pagination, or policy
 * failures that are not storage-layer `WorkspaceError` conditions.
 */
export class ToolApplicationError extends Error {
  readonly code: McpToolErrorCode;

  constructor(code: McpToolErrorCode, message?: string) {
    super(message ?? ERROR_MAP[code].message);
    this.name = "ToolApplicationError";
    this.code = code;
  }
}

export function isToolApplicationError(value: unknown): value is ToolApplicationError {
  return value instanceof ToolApplicationError;
}

export type McpErrorCategory =
  | "invalid_argument"
  | "configuration"
  | "not_found"
  | "integrity"
  | "schema"
  | "security"
  | "limit"
  | "cancelled"
  | "internal";

export interface SanitizedErrorPayload {
  readonly error: {
    readonly code: McpToolErrorCode;
    readonly category: McpErrorCategory;
    readonly message: string;
    readonly retryable: boolean;
  };
}

interface ErrorMappingEntry {
  readonly category: McpErrorCategory;
  readonly message: string;
  readonly retryable: boolean;
}

/**
 * Static, sanitized mapping table. Messages are server-authored literals and never
 * interpolate dynamic OS messages, stack traces, host paths, credentials, Zod issues,
 * or raw document contents.
 */
const ERROR_MAP: Readonly<Record<McpToolErrorCode, ErrorMappingEntry>> = Object.freeze({
  INVALID_CONFIGURATION: {
    category: "configuration",
    message: "Server workspace configuration is invalid.",
    retryable: false,
  },
  WORKSPACE_NOT_FOUND: {
    category: "not_found",
    message: "Configured PH0MBER workspace was not found.",
    retryable: false,
  },
  INVALID_REPORT_ID: {
    category: "invalid_argument",
    message: "Report identifier format is invalid.",
    retryable: false,
  },
  INVALID_CONTENT_HASH: {
    category: "invalid_argument",
    message: "Content hash format is invalid.",
    retryable: false,
  },
  PATH_NOT_ALLOWED: {
    category: "security",
    message: "Requested resource path is not allowed.",
    retryable: false,
  },
  UNSAFE_FILE_TYPE: {
    category: "security",
    message: "Requested resource failed file safety checks.",
    retryable: false,
  },
  REPORT_NOT_FOUND: {
    category: "not_found",
    message: "Requested report resource was not found.",
    retryable: false,
  },
  FILE_TOO_LARGE: {
    category: "limit",
    message: "Requested document exceeds the configured input size limit.",
    retryable: false,
  },
  INVALID_ENCODING: {
    category: "schema",
    message: "Stored document is not valid UTF-8.",
    retryable: false,
  },
  INVALID_JSON: {
    category: "schema",
    message: "Stored document is not valid JSON.",
    retryable: false,
  },
  PERMISSION_DENIED: {
    category: "security",
    message: "Read access to the requested resource was denied.",
    retryable: false,
  },
  FILE_CHANGED: {
    category: "integrity",
    message: "Stored document changed during reading. Retry the request.",
    retryable: true,
  },
  READ_FAILED: {
    category: "internal",
    message: "Failed to read the requested resource.",
    retryable: true,
  },
  UNSUPPORTED_SCHEMA_VERSION: {
    category: "schema",
    message: "Document schema version is not supported.",
    retryable: false,
  },
  SCHEMA_VALIDATION_FAILED: {
    category: "schema",
    message: "Stored document failed schema validation.",
    retryable: false,
  },
  INTEGRITY_MISMATCH: {
    category: "integrity",
    message: "Document content does not match its expected SHA-256 digest.",
    retryable: false,
  },
  REPORT_ID_MISMATCH: {
    category: "integrity",
    message: "Document identifier does not match the requested report.",
    retryable: false,
  },
  DOCUMENT_TOO_COMPLEX: {
    category: "limit",
    message: "Stored document exceeds configured JSON complexity limits.",
    retryable: false,
  },
  INVALID_DOCUMENT_STRUCTURE: {
    category: "schema",
    message: "Stored document has an unsupported JSON structure.",
    retryable: false,
  },
  INVALID_INPUT: {
    category: "invalid_argument",
    message: "Tool arguments failed input validation.",
    retryable: false,
  },
  INVALID_CURSOR: {
    category: "invalid_argument",
    message: "Pagination cursor is invalid or does not match the current query.",
    retryable: false,
  },
  RATE_LIMITED: {
    category: "limit",
    message: "Server request limit reached. Retry shortly.",
    retryable: true,
  },
  REQUEST_TIMEOUT: {
    category: "limit",
    message: "Request exceeded the configured processing time limit.",
    retryable: true,
  },
  RESPONSE_TOO_LARGE: {
    category: "limit",
    message: "Response exceeds the configured size limit. Request fewer items or narrow filters.",
    retryable: false,
  },
  OUTPUT_VALIDATION_FAILED: {
    category: "internal",
    message: "Tool output failed schema validation.",
    retryable: false,
  },
  REQUEST_CANCELLED: {
    category: "cancelled",
    message: "Request was cancelled before completion.",
    retryable: true,
  },
  INTERNAL_ERROR: {
    category: "internal",
    message: "An unexpected internal error occurred.",
    retryable: false,
  },
});

export function resolveMcpToolErrorCode(error: unknown): McpToolErrorCode {
  if (isToolApplicationError(error)) {
    return error.code;
  }
  if (isWorkspaceError(error)) {
    const code: WorkspaceErrorCode = error.code;
    return code;
  }
  return "INTERNAL_ERROR";
}

export function buildSanitizedErrorPayload(code: McpToolErrorCode): SanitizedErrorPayload {
  const entry = ERROR_MAP[code];
  return Object.freeze({
    error: Object.freeze({
      code,
      category: entry.category,
      message: entry.message,
      retryable: entry.retryable,
    }),
  });
}

export function createSanitizedToolError(code: McpToolErrorCode): ToolErrorResult {
  const payload = buildSanitizedErrorPayload(code);
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify(payload),
      },
    ],
    structuredContent: { error: payload.error },
  };
}

export function mapErrorToToolResult(error: unknown): {
  readonly code: McpToolErrorCode;
  readonly result: ToolErrorResult;
} {
  const code = resolveMcpToolErrorCode(error);
  return {
    code,
    result: createSanitizedToolError(code),
  };
}
