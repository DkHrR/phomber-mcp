import { describe, expect, it } from "vitest";
import {
  isValidPartialDate,
  validateInvestigationDocument,
} from "../../src/domain/schemas/index.js";
import { WorkspaceError } from "../../src/errors/workspace-error.js";
import {
  OTHER_REPORT_ID,
  SYNTHETIC_EVIDENCE_ID,
  SYNTHETIC_FINDING_FINGERPRINT,
  SYNTHETIC_FINDING_ID,
  SYNTHETIC_SOURCE_ID,
  VALID_REPORT_ID,
  makeFullInvestigation,
  makeMinimalInvestigation,
} from "../fixtures/domain-fixtures.js";

describe("isValidPartialDate", () => {
  it("validates YYYY, YYYY-MM, and calendar YYYY-MM-DD including leap years", () => {
    expect(isValidPartialDate("2026")).toBe(true);
    expect(isValidPartialDate("2026-04")).toBe(true);
    expect(isValidPartialDate("2024-02-29")).toBe(true);
    expect(isValidPartialDate("2026-02-29")).toBe(false);
    expect(isValidPartialDate("2026-13-01")).toBe(false);
    expect(isValidPartialDate("2026-00")).toBe(false);
    expect(isValidPartialDate("bad-date")).toBe(false);
  });
});

describe("validateInvestigationDocument", () => {
  it("accepts minimal and fully populated upstream-compatible investigations", () => {
    const minimal = makeMinimalInvestigation();
    expect(validateInvestigationDocument(minimal, VALID_REPORT_ID).id).toBe(VALID_REPORT_ID);

    const full = makeFullInvestigation();
    const parsed = validateInvestigationDocument(full, VALID_REPORT_ID);
    expect(parsed.id).toBe(VALID_REPORT_ID);
    expect(parsed.findings[0]?.confidence.score).toBeNull();
    expect(parsed.ai?.sections[0]?.blocks).toHaveLength(5);
  });

  it("accepts empty usage object {} matching upstream html.ts output", () => {
    const inv = makeMinimalInvestigation();
    inv["usage"] = {};
    expect(() => validateInvestigationDocument(inv, VALID_REPORT_ID)).not.toThrow();
  });

  it("rejects non-object documents and unsupported schema versions", () => {
    expect(() => validateInvestigationDocument(null, VALID_REPORT_ID)).toThrowError(
      expect.objectContaining({ code: "INVALID_DOCUMENT_STRUCTURE" }),
    );
    expect(() => validateInvestigationDocument([], VALID_REPORT_ID)).toThrowError(
      expect.objectContaining({ code: "INVALID_DOCUMENT_STRUCTURE" }),
    );

    const future = makeMinimalInvestigation();
    future["schema_version"] = "2.0";
    expect(() => validateInvestigationDocument(future, VALID_REPORT_ID)).toThrowError(
      expect.objectContaining({ code: "UNSUPPORTED_SCHEMA_VERSION" }),
    );
  });

  it("rejects mismatched report IDs with REPORT_ID_MISMATCH", () => {
    const inv = makeMinimalInvestigation(OTHER_REPORT_ID);
    expect(() => validateInvestigationDocument(inv, VALID_REPORT_ID)).toThrowError(
      expect.objectContaining({ code: "REPORT_ID_MISMATCH" }),
    );
  });

  it("rejects unknown fields on strict objects without leaking raw values or Zod dumps", () => {
    const inv = makeMinimalInvestigation();
    inv["unexpected_secret_field"] = "TOP_SECRET_VALUE_SHOULD_NOT_LEAK";

    let caught: unknown;
    try {
      validateInvestigationDocument(inv, VALID_REPORT_ID);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(WorkspaceError);
    const err = caught as WorkspaceError;
    expect(err.code).toBe("SCHEMA_VALIDATION_FAILED");
    expect(err.message).not.toContain("TOP_SECRET_VALUE_SHOULD_NOT_LEAK");
    expect(err.message).not.toContain("unexpected_secret_field");
  });

  it("rejects missing required fields, wrong types, invalid IDs, and incompatible research flags", () => {
    const missingSummary = makeMinimalInvestigation();
    delete missingSummary["summary"];
    expect(() => validateInvestigationDocument(missingSummary, VALID_REPORT_ID)).toThrowError(
      expect.objectContaining({ code: "SCHEMA_VALIDATION_FAILED" }),
    );

    const badId = makeMinimalInvestigation();
    badId["id"] = "INVALID_UPPERCASE";
    expect(() => validateInvestigationDocument(badId, VALID_REPORT_ID)).toThrowError(
      expect.objectContaining({ code: "SCHEMA_VALIDATION_FAILED" }),
    );

    const badResearch = makeMinimalInvestigation();
    badResearch["input"] = {
      schema_version: "1.0",
      subject: { name: "Avery Example" },
      research: { ai_only: true, offline: true },
    };
    expect(() => validateInvestigationDocument(badResearch, VALID_REPORT_ID)).toThrowError(
      expect.objectContaining({ code: "SCHEMA_VALIDATION_FAILED" }),
    );

    const noIdentifier = makeMinimalInvestigation();
    noIdentifier["input"] = {
      schema_version: "1.0",
      subject: { location: "Only Location" },
    };
    expect(() => validateInvestigationDocument(noIdentifier, VALID_REPORT_ID)).toThrowError(
      expect.objectContaining({ code: "SCHEMA_VALIDATION_FAILED" }),
    );

    const socialNoHandleOrUrl = makeMinimalInvestigation();
    socialNoHandleOrUrl["input"] = {
      schema_version: "1.0",
      subject: {
        name: "Avery Example",
        socials: [{ platform: "github" }],
      },
    };
    expect(() => validateInvestigationDocument(socialNoHandleOrUrl, VALID_REPORT_ID)).toThrowError(
      expect.objectContaining({ code: "SCHEMA_VALIDATION_FAILED" }),
    );

    const socialUrlOnlyIdentifier = makeMinimalInvestigation();
    socialUrlOnlyIdentifier["input"] = {
      schema_version: "1.0",
      subject: {
        socials: [{ platform: "github", url: "https://github.com/avery-example" }],
      },
    };
    expect(() =>
      validateInvestigationDocument(socialUrlOnlyIdentifier, VALID_REPORT_ID),
    ).not.toThrow();

    const aiOnlyWithAiFalse = makeMinimalInvestigation();
    aiOnlyWithAiFalse["input"] = {
      schema_version: "1.0",
      subject: { name: "Avery Example" },
      research: { ai_only: true, ai: false },
    };
    expect(() => validateInvestigationDocument(aiOnlyWithAiFalse, VALID_REPORT_ID)).toThrowError(
      expect.objectContaining({ code: "SCHEMA_VALIDATION_FAILED" }),
    );

    const aiOnlyValid = makeMinimalInvestigation();
    aiOnlyValid["input"] = {
      schema_version: "1.0",
      subject: { name: "Avery Example" },
      research: { ai_only: true, ai: true, offline: false },
    };
    expect(() => validateInvestigationDocument(aiOnlyValid, VALID_REPORT_ID)).not.toThrow();

    const emptyArticleSection = makeFullInvestigation();
    (emptyArticleSection["ai"] as { sections: Record<string, unknown>[] }).sections = [
      { title: "Empty Section" },
    ];
    expect(() => validateInvestigationDocument(emptyArticleSection, VALID_REPORT_ID)).toThrowError(
      expect.objectContaining({ code: "SCHEMA_VALIDATION_FAILED" }),
    );

    const blocksOnlySection = makeFullInvestigation();
    delete (blocksOnlySection["ai"] as { sections: Record<string, unknown>[] }).sections[0]![
      "paragraphs"
    ];
    expect(() => validateInvestigationDocument(blocksOnlySection, VALID_REPORT_ID)).not.toThrow();
  });

  it("rejects duplicate IDs, broken references, invalid reviews, and invalid article blocks", () => {
    const dupSources = makeFullInvestigation();
    const sources = dupSources["sources"] as Record<string, unknown>[];
    sources.push({ ...sources[0]! });
    expect(() => validateInvestigationDocument(dupSources, VALID_REPORT_ID)).toThrowError(
      expect.objectContaining({ code: "SCHEMA_VALIDATION_FAILED" }),
    );

    const brokenFinding = makeFullInvestigation();
    (brokenFinding["findings"] as { source_ids: string[] }[])[0]!.source_ids = ["missing-source"];
    expect(() => validateInvestigationDocument(brokenFinding, VALID_REPORT_ID)).toThrowError(
      expect.objectContaining({ code: "SCHEMA_VALIDATION_FAILED" }),
    );

    const brokenEvidence = makeFullInvestigation();
    (brokenEvidence["evidence"] as { finding_id: string }[])[0]!.finding_id = "missing-finding";
    expect(() => validateInvestigationDocument(brokenEvidence, VALID_REPORT_ID)).toThrowError(
      expect.objectContaining({ code: "SCHEMA_VALIDATION_FAILED" }),
    );

    const brokenTimeline = makeFullInvestigation();
    (brokenTimeline["timeline"] as { source_ids: string[] }[])[0]!.source_ids = ["missing-source"];
    expect(() => validateInvestigationDocument(brokenTimeline, VALID_REPORT_ID)).toThrowError(
      expect.objectContaining({ code: "SCHEMA_VALIDATION_FAILED" }),
    );

    const brokenPortrait = makeFullInvestigation();
    (brokenPortrait["portrait"] as { source_id: string }).source_id = "missing-source";
    expect(() => validateInvestigationDocument(brokenPortrait, VALID_REPORT_ID)).toThrowError(
      expect.objectContaining({ code: "SCHEMA_VALIDATION_FAILED" }),
    );

    const badReview = makeFullInvestigation();
    (badReview["reviews"] as Record<string, unknown>[])[0]!["identity"] = "different";
    expect(() => validateInvestigationDocument(badReview, VALID_REPORT_ID)).toThrowError(
      expect.objectContaining({ code: "SCHEMA_VALIDATION_FAILED" }),
    );

    const dupTitles = makeFullInvestigation();
    const sections = (dupTitles["ai"] as { sections: Record<string, unknown>[] }).sections;
    sections.push({
      title: "overview",
      paragraphs: [{ text: "Duplicate title.", evidence_ids: [SYNTHETIC_EVIDENCE_ID] }],
    });
    expect(() => validateInvestigationDocument(dupTitles, VALID_REPORT_ID)).toThrowError(
      expect.objectContaining({ code: "SCHEMA_VALIDATION_FAILED" }),
    );

    const reservedTitle = makeFullInvestigation();
    (reservedTitle["ai"] as { sections: { title: string }[] }).sections[0]!.title = "References";
    expect(() => validateInvestigationDocument(reservedTitle, VALID_REPORT_ID)).toThrowError(
      expect.objectContaining({ code: "SCHEMA_VALIDATION_FAILED" }),
    );

    const badQuote = makeFullInvestigation();
    const blocks = (badQuote["ai"] as { sections: { blocks: Record<string, unknown>[] }[] })
      .sections[0]!.blocks;
    blocks[2]!["text"] = "Text not present in cited excerpt";
    expect(() => validateInvestigationDocument(badQuote, VALID_REPORT_ID)).toThrowError(
      expect.objectContaining({ code: "SCHEMA_VALIDATION_FAILED" }),
    );

    const badTableWidth = makeFullInvestigation();
    const tableBlock = (
      badTableWidth["ai"] as { sections: { blocks: { rows?: { cells: string[] }[] }[] }[] }
    ).sections[0]!.blocks[4]!;
    tableBlock.rows![0]!.cells = ["only-one-cell"];
    expect(() => validateInvestigationDocument(badTableWidth, VALID_REPORT_ID)).toThrowError(
      expect.objectContaining({ code: "SCHEMA_VALIDATION_FAILED" }),
    );

    const rejectedEvidenceCited = makeMinimalInvestigation();
    rejectedEvidenceCited["input"] = {
      schema_version: "1.0",
      subject: {
        type: "person",
        name: "Avery Example",
        location: "Synthetic City",
      },
    };
    rejectedEvidenceCited["findings"] = [
      {
        id: SYNTHETIC_FINDING_ID,
        category: "professional",
        field: "company",
        value: "Northwind Robotics Lab",
        status: "verified",
        source_ids: [SYNTHETIC_SOURCE_ID],
        confidence: {
          score: null,
          explanation: "Exact field from synthetic fixture.",
        },
        identity: "anchored",
      },
    ];
    rejectedEvidenceCited["sources"] = [
      {
        id: SYNTHETIC_SOURCE_ID,
        adapter: "github",
        url: "https://api.github.com/users/avery-example",
        retrieved_at: "2026-11-18T09:01:00.000Z",
        status: "ok",
      },
    ];
    rejectedEvidenceCited["evidence"] = [
      {
        id: SYNTHETIC_EVIDENCE_ID,
        finding_id: SYNTHETIC_FINDING_ID,
        source_id: SYNTHETIC_SOURCE_ID,
        excerpt: "company: Northwind Robotics Lab",
        retrieved_at: "2026-11-18T09:01:00.000Z",
      },
    ];
    rejectedEvidenceCited["reviews"] = [
      {
        id: "review-reject",
        finding_id: SYNTHETIC_FINDING_ID,
        evidence_hash: SYNTHETIC_FINDING_FINGERPRINT,
        decision: "rejected",
        identity: "unresolved",
        reason: "Rejected in synthetic test.",
        analyst: "Synthetic Analyst",
        created_at: "2026-11-18T09:11:00.000Z",
      },
    ];
    rejectedEvidenceCited["ai"] = {
      model: "deepseek-flash",
      status: "complete",
      limitations: [],
      sections: [
        {
          title: "Overview",
          paragraphs: [{ text: "Cited rejected claim.", evidence_ids: [SYNTHETIC_EVIDENCE_ID] }],
        },
      ],
    };
    expect(() =>
      validateInvestigationDocument(rejectedEvidenceCited, VALID_REPORT_ID),
    ).toThrowError(expect.objectContaining({ code: "SCHEMA_VALIDATION_FAILED" }));

    // A stale review (whose evidence_hash does not match the current finding fingerprint)
    // must NOT suppress the evidence citation on historical reports.
    const staleRejectedReview = makeFullInvestigation();
    (staleRejectedReview["reviews"] as Record<string, unknown>[])[0] = {
      id: "review-stale-reject",
      finding_id: SYNTHETIC_FINDING_ID,
      evidence_hash: SYNTHETIC_FINDING_FINGERPRINT,
      decision: "rejected",
      identity: "unresolved",
      reason: "Stale review from before subject/source fields changed.",
      analyst: "Synthetic Analyst",
      created_at: "2026-11-18T09:11:00.000Z",
    };
    expect(() => validateInvestigationDocument(staleRejectedReview, VALID_REPORT_ID)).not.toThrow();

    const dupAudit = makeFullInvestigation();
    const tasks = dupAudit["tasks"] as Record<string, unknown>[];
    tasks.push({ ...tasks[0]! });
    expect(() => validateInvestigationDocument(dupAudit, VALID_REPORT_ID)).toThrowError(
      expect.objectContaining({ code: "SCHEMA_VALIDATION_FAILED" }),
    );

    // Ensure valid source ID sanity check passes when unchanged.
    expect(SYNTHETIC_SOURCE_ID).toHaveLength(16);
  });
});
