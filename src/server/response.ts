import type {
  CallToolResult,
  ToolErrorResult,
  ToolResultWithStructuredContent,
} from "@modelcontextprotocol/server";
import type { z } from "zod/v4";
import { createSanitizedToolError } from "../errors/mcp-error-mapper.js";
import { isPlainJsonObject } from "../security/json-complexity.js";

/**
 * Integration hook for Phase 6 sensitive-data redaction and prompt-injection
 * framing policies. Runs strictly before output schema validation and byte-size
 * accounting so secrets cannot leak before truncation or rejection.
 */
export interface ResponsePolicy {
  readonly transform?: (value: unknown) => unknown;
}

export interface FormatToolResponseOptions {
  readonly maxResponseBytes: number;
  readonly policy?: ResponsePolicy;
}

export type FormattedToolSuccess<T> = ToolResultWithStructuredContent<T> & {
  content: CallToolResult["content"];
};

/**
 * Measures the serialized UTF-8 byte length of the full MCP `CallToolResult`
 * envelope, accounting for both `content[0].text` and `structuredContent`.
 */
export function measureSerializedResultBytes(result: object): number {
  return Buffer.byteLength(JSON.stringify(result), "utf8");
}

/**
 * Validates, budgets, and formats a structured MCP tool response.
 *
 * - Never truncates serialized JSON at an arbitrary byte boundary.
 * - Rejects non-object outputs (MCP `structuredContent` must be a JSON object).
 * - Accounts for duplicated `content[0].text` + `structuredContent` UTF-8 bytes.
 * - Returns a small, valid, sanitized `ToolErrorResult` if validation fails or
 *   the serialized envelope exceeds `maxResponseBytes`.
 */
export function formatToolSuccess<TOutput extends z.ZodType>(
  outputSchema: TOutput,
  data: z.input<TOutput>,
  options: FormatToolResponseOptions,
): FormattedToolSuccess<z.output<TOutput>> | ToolErrorResult {
  let candidate: unknown = data;
  if (options.policy?.transform !== undefined) {
    try {
      candidate = options.policy.transform(data);
    } catch {
      return createSanitizedToolError("INTERNAL_ERROR");
    }
  }

  const parsed = outputSchema.safeParse(candidate);
  if (!parsed.success || !isPlainJsonObject(parsed.data)) {
    return createSanitizedToolError("OUTPUT_VALIDATION_FAILED");
  }

  let serializedText: string;
  let totalBytes: number;
  const result: FormattedToolSuccess<z.output<TOutput>> = {
    content: [],
    structuredContent: parsed.data,
  };

  try {
    serializedText = JSON.stringify(parsed.data);
    result.content = [
      {
        type: "text",
        text: serializedText,
      },
    ];
    totalBytes = measureSerializedResultBytes(result);
  } catch {
    return createSanitizedToolError("OUTPUT_VALIDATION_FAILED");
  }

  if (totalBytes > options.maxResponseBytes) {
    return createSanitizedToolError("RESPONSE_TOO_LARGE");
  }

  return result;
}
