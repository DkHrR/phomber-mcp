import { describe, expect, it } from "vitest";
import {
  OPAQUE_REPORT_REF_PATTERN,
  PRIVACY_MODES,
  SessionReportRefCodec,
  ToolReportIdSchema,
  createDefenseInDepthResponsePolicy,
  createPrivacyPolicy,
  formatReportIdForOutput,
  resolveReportIdInput,
} from "../../src/security/privacy-policy.js";

describe("privacy-policy", () => {
  it("exposes strictly standard and strict modes with no unredacted mode", () => {
    expect(PRIVACY_MODES).toEqual(["standard", "strict"]);

    const standard = createPrivacyPolicy("standard");
    expect(Object.isFrozen(standard)).toBe(true);
    expect(standard.mode).toBe("standard");
    expect(standard.omitReportNames).toBe(false);
    expect(standard.opaqueReportIds).toBe(false);
    expect(standard.originOnlyUrls).toBe(false);
    expect(standard.suppressQueryTermsEcho).toBe(false);

    const strict = createPrivacyPolicy("strict");
    expect(Object.isFrozen(strict)).toBe(true);
    expect(strict.mode).toBe("strict");
    expect(strict.omitReportNames).toBe(true);
    expect(strict.omitFindingValues).toBe(true);
    expect(strict.omitExcerpts).toBe(true);
    expect(strict.omitFreeTextSections).toBe(true);
    expect(strict.omitClaimPreviews).toBe(true);
    expect(strict.omitSnippets).toBe(true);
    expect(strict.suppressQueryTermsEcho).toBe(true);
    expect(strict.originOnlyUrls).toBe(true);
    expect(strict.opaqueReportIds).toBe(true);
  });

  it("maps real report IDs to deterministic session-scoped opaque tokens and enforces eviction", () => {
    const keyA = Buffer.alloc(32, 1);
    const keyB = Buffer.alloc(32, 2);
    const codecA = new SessionReportRefCodec(keyA);
    const codecB = new SessionReportRefCodec(keyB);

    const realId = "avery-case-00000000-0000-4000-8000-000000000001";
    const tokenA1 = codecA.toOpaque(realId);
    const tokenA2 = codecA.toOpaque(realId);
    const tokenB = codecB.toOpaque(realId);

    expect(tokenA1).toMatch(OPAQUE_REPORT_REF_PATTERN);
    expect(tokenA1).toBe(tokenA2);
    expect(tokenA1).not.toBe(tokenB);
    expect(codecA.resolveInput(tokenA1)).toBe(realId);
    expect(codecA.resolveInput(realId)).toBe(realId);

    expect(() => codecA.resolveInput("rpt_0000000000000000")).toThrowError(
      expect.objectContaining({ code: "REPORT_NOT_FOUND" }),
    );

    // Reject opaque token supplied in standard mode; accept in strict mode.
    const standard = createPrivacyPolicy("standard", keyA);
    const strict = createPrivacyPolicy("strict", keyA);
    expect(formatReportIdForOutput(standard, realId)).toBe(realId);
    const strictOut = formatReportIdForOutput(strict, realId);
    expect(strictOut).toMatch(OPAQUE_REPORT_REF_PATTERN);
    expect(resolveReportIdInput(strict, strictOut)).toBe(realId);
    expect(resolveReportIdInput(standard, realId)).toBe(realId);
    expect(() => resolveReportIdInput(standard, strictOut)).toThrowError(
      expect.objectContaining({ code: "INVALID_REPORT_ID" }),
    );

    // Validate ToolReportIdSchema accepts real IDs and opaque refs, rejects traversal.
    expect(ToolReportIdSchema.safeParse(realId).success).toBe(true);
    expect(ToolReportIdSchema.safeParse(strictOut).success).toBe(true);
    expect(ToolReportIdSchema.safeParse("../credentials.json").success).toBe(false);
    expect(ToolReportIdSchema.safeParse("rpt_NOTHEX").success).toBe(false);

    // Verify bounded eviction at MAX_OPAQUE_REFS (10,000).
    const bounded = new SessionReportRefCodec(keyA);
    const firstToken = bounded.toOpaque("report-000000");
    for (let i = 1; i <= 10_000; i += 1) {
      bounded.toOpaque(`report-${String(i).padStart(6, "0")}`);
    }
    expect(() => bounded.resolveInput(firstToken)).toThrowError(
      expect.objectContaining({ code: "REPORT_NOT_FOUND" }),
    );
    expect(bounded.resolveInput(bounded.toOpaque("report-010000"))).toBe("report-010000");
  });

  it("createDefenseInDepthResponsePolicy sanitizes free text without mutating inputs or breaking IDs/URLs", () => {
    const policy = createPrivacyPolicy("standard");
    const responsePolicy = createDefenseInDepthResponsePolicy(policy);
    const sentinel = "alice.secret@example.invalid";
    const createdAt = "2026-11-18T12:00:00.000Z";
    const dateObj = new Date(createdAt);

    const input = {
      report_id: "avery-00000000-0000-4000-8000-000000000001",
      created_at: createdAt,
      url: "https://example.org/page",
      final_url: null,
      note: `Contact ${sentinel} and sk-DUMMYSECRET1234567890`,
      omitted: undefined,
      nested: [{ text: `Leak ${sentinel}`, count: 3 }, null, true, dateObj],
    };

    expect(responsePolicy.transform).toBeTypeOf("function");
    const output = responsePolicy.transform!(input) as Record<string, unknown>;
    expect(output).not.toBe(input);
    expect(input.note).toContain(sentinel);
    expect(output["report_id"]).toBe(input.report_id);
    expect(output["created_at"]).toBe(createdAt);
    expect(output["url"]).toBe("https://example.org/page");
    expect(output["final_url"]).toBeNull();
    expect("omitted" in output).toBe(false);
    expect(String(output["note"])).not.toContain(sentinel);
    expect(String(output["note"])).not.toContain("sk-DUMMYSECRET1234567890");
    const nested = output["nested"] as unknown[];
    expect(String((nested[0] as Record<string, unknown>)["text"])).not.toContain(sentinel);
    expect(nested[1]).toBeNull();
    expect(nested[2]).toBe(true);
    expect(nested[3]).toBe(dateObj);
  });
});
