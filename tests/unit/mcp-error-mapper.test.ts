import { describe, expect, it } from "vitest";
import {
  MCP_TOOL_ERROR_CODES,
  ToolApplicationError,
  buildSanitizedErrorPayload,
  createSanitizedToolError,
  isToolApplicationError,
  mapErrorToToolResult,
} from "../../src/errors/mcp-error-mapper.js";
import { WORKSPACE_ERROR_CODES, WorkspaceError } from "../../src/errors/workspace-error.js";

describe("mcp-error-mapper", () => {
  it("maps every WorkspaceErrorCode to a static, sanitized MCP error payload", () => {
    for (const code of WORKSPACE_ERROR_CODES) {
      const secretDetail = `C:\\Users\\secret\\${code}\\token=DUMMY_SECRET_123`;
      const mapped = mapErrorToToolResult(new WorkspaceError(code, secretDetail));

      expect(mapped.code).toBe(code);
      expect(mapped.result.isError).toBe(true);
      expect(mapped.result.content[0]?.type).toBe("text");

      const payload = mapped.result.structuredContent as {
        error: { code: string; category: string; message: string; retryable: boolean };
      };
      expect(payload.error.code).toBe(code);
      expect(typeof payload.error.category).toBe("string");
      expect(typeof payload.error.retryable).toBe("boolean");
      expect(payload.error.message.length).toBeGreaterThan(0);
      expect(payload.error.message).not.toContain("DUMMY_SECRET_123");
      expect(payload.error.message).not.toContain("Users\\secret");

      if (mapped.result.content[0]?.type === "text") {
        expect(JSON.parse(mapped.result.content[0].text)).toEqual(payload);
      }
    }
  });

  it("distinguishes retryable errors accurately", () => {
    expect(buildSanitizedErrorPayload("FILE_CHANGED").error.retryable).toBe(true);
    expect(buildSanitizedErrorPayload("READ_FAILED").error.retryable).toBe(true);
    expect(buildSanitizedErrorPayload("REQUEST_CANCELLED").error.retryable).toBe(true);
    expect(buildSanitizedErrorPayload("RATE_LIMITED").error).toMatchObject({
      category: "limit",
      retryable: true,
    });
    expect(buildSanitizedErrorPayload("REQUEST_TIMEOUT").error).toMatchObject({
      category: "limit",
      retryable: true,
    });
    expect(buildSanitizedErrorPayload("INTEGRITY_MISMATCH").error.retryable).toBe(false);
    expect(buildSanitizedErrorPayload("REPORT_NOT_FOUND").error.retryable).toBe(false);
  });

  it("sanitizes arbitrary unexpected errors without leaking stacks, paths, or credentials", () => {
    const rawError = new Error("ENOENT: open /home/alice/.phomber/credentials.json sk-secret-999");
    rawError.stack = "Error: secret stack\n    at secretFn (/home/alice/app.js:12:3)";

    const mapped = mapErrorToToolResult(rawError);
    expect(mapped.code).toBe("INTERNAL_ERROR");

    const serialized = JSON.stringify(mapped.result);
    expect(serialized).not.toContain("ENOENT");
    expect(serialized).not.toContain("/home/alice");
    expect(serialized).not.toContain("credentials.json");
    expect(serialized).not.toContain("sk-secret-999");
    expect(serialized).not.toContain("secret stack");

    const nonErrorMapped = mapErrorToToolResult("RAW_STRING_LEAK");
    expect(nonErrorMapped.code).toBe("INTERNAL_ERROR");
    expect(JSON.stringify(nonErrorMapped.result)).not.toContain("RAW_STRING_LEAK");
  });

  it("maps ToolApplicationError codes directly and keeps payloads under 1 KiB", () => {
    const appErr = new ToolApplicationError("INVALID_CURSOR");
    expect(isToolApplicationError(appErr)).toBe(true);
    expect(isToolApplicationError(new Error("other"))).toBe(false);
    const mapped = mapErrorToToolResult(appErr);
    expect(mapped.code).toBe("INVALID_CURSOR");
    expect(mapped.result.structuredContent).toMatchObject({
      error: { code: "INVALID_CURSOR", category: "invalid_argument", retryable: false },
    });

    for (const code of MCP_TOOL_ERROR_CODES) {
      const result = createSanitizedToolError(code);
      expect(Buffer.byteLength(JSON.stringify(result), "utf8")).toBeLessThan(1024);
    }
  });
});
