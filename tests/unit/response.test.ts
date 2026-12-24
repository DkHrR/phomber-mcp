import { describe, expect, it } from "vitest";
import { z } from "zod/v4";
import { formatToolSuccess, measureSerializedResultBytes } from "../../src/server/response.js";

const SummarySchema = z
  .object({
    text: z.string(),
    count: z.number().int(),
  })
  .strict();

describe("formatToolSuccess", () => {
  it("formats validated structuredContent and matching JSON text content", () => {
    const result = formatToolSuccess(
      SummarySchema,
      { text: "synthetic-ok", count: 2 },
      { maxResponseBytes: 1024 },
    );
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual({ text: "synthetic-ok", count: 2 });
    const first = result.content?.[0];
    expect(first?.type).toBe("text");
    if (first?.type === "text") {
      expect(JSON.parse(first.text)).toEqual({ text: "synthetic-ok", count: 2 });
    }
  });

  it("counts duplicated UTF-8 bytes across both text and structuredContent", () => {
    // Each emoji is 4 UTF-8 bytes and appears in both text and structuredContent.
    const emojiPayload = { text: "🚀".repeat(40), count: 1 };
    const fit = formatToolSuccess(SummarySchema, emojiPayload, { maxResponseBytes: 4096 });
    expect(fit.isError).not.toBe(true);
    const exactBytes = measureSerializedResultBytes(fit);
    expect(exactBytes).toBeGreaterThan(320);

    const atLimit = formatToolSuccess(SummarySchema, emojiPayload, {
      maxResponseBytes: exactBytes,
    });
    expect(atLimit.isError).not.toBe(true);

    const overLimit = formatToolSuccess(SummarySchema, emojiPayload, {
      maxResponseBytes: exactBytes - 1,
    });
    expect(overLimit.isError).toBe(true);
    expect(overLimit.structuredContent).toMatchObject({
      error: { code: "RESPONSE_TOO_LARGE", category: "limit" },
    });
    // Oversized responses never emit truncated partial JSON.
    expect(measureSerializedResultBytes(overLimit)).toBeLessThan(1024);
    const errText = overLimit.content?.[0];
    if (errText?.type === "text") {
      expect(() => JSON.parse(errText.text) as unknown).not.toThrow();
    }
  });

  it("rejects invalid outputs without leaking raw Zod dumps or secret field values", () => {
    const result = formatToolSuccess(
      SummarySchema,
      { text: "ok", count: 1, extra: "SECRET_OUTPUT_LEAK" } as unknown as {
        text: string;
        count: number;
      },
      { maxResponseBytes: 1024 },
    );
    expect(result.isError).toBe(true);
    const serialized = JSON.stringify(result);
    expect(result.structuredContent).toMatchObject({
      error: { code: "OUTPUT_VALIDATION_FAILED" },
    });
    expect(serialized).not.toContain("SECRET_OUTPUT_LEAK");
    expect(serialized).not.toContain("Unrecognized key");
  });

  it("rejects non-object output schemas cleanly", () => {
    const result = formatToolSuccess(z.string(), "plain-string", { maxResponseBytes: 1024 });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { code: "OUTPUT_VALIDATION_FAILED" },
    });
  });

  it("applies the optional Phase 6 response policy hook before validation and handles hook failures", () => {
    const transformed = formatToolSuccess(
      SummarySchema,
      { text: "raw-email@example.org", count: 1 },
      {
        maxResponseBytes: 1024,
        policy: {
          transform: (value) => {
            const obj = value as { text: string; count: number };
            return { ...obj, text: "[redacted]" };
          },
        },
      },
    );
    expect(transformed.isError).not.toBe(true);
    expect(transformed.structuredContent).toEqual({ text: "[redacted]", count: 1 });

    const failedPolicy = formatToolSuccess(
      SummarySchema,
      { text: "secret", count: 1 },
      {
        maxResponseBytes: 1024,
        policy: {
          transform: () => {
            throw new Error("POLICY_CRASH_SECRET");
          },
        },
      },
    );
    expect(failedPolicy.isError).toBe(true);
    expect(failedPolicy.structuredContent).toMatchObject({ error: { code: "INTERNAL_ERROR" } });
    expect(JSON.stringify(failedPolicy)).not.toContain("POLICY_CRASH_SECRET");
  });
});
