import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createPhomberAdapter,
  type PhomberDataAdapter,
} from "../../src/adapters/phomber-adapter.js";
import {
  deriveSubjectDisplayLabel,
  evaluateEvidenceArticleEligibility,
} from "../../src/domain/trust.js";
import { getCitations } from "../../src/domain/citations-service.js";
import { compareReportVersions } from "../../src/domain/diff-service.js";
import { getEvidence } from "../../src/domain/evidence-service.js";
import { getReportSummary, listReports } from "../../src/domain/report-service.js";
import { searchReports, tokenizeSearchQuery } from "../../src/domain/search-service.js";
import { createWorkspaceReader } from "../../src/workspace/index.js";
import {
  CASE_A_ID,
  CASE_B_ID,
  CORRUPTED_REVISION_HASH,
  DELETED_CASE_ID,
  DUMMY_API_KEY_IN_TEXT,
  DUMMY_CUSTOM_METADATA_TOKEN,
  DUMMY_EMAIL_IN_TEXT,
  DUMMY_PHONE_IN_TEXT,
  DUMMY_QUERY_SECRET,
  DUMMY_SECRET_CREDENTIAL,
  EV_COMPANY,
  FND_COMPANY,
  FND_LOCATION_REJECTED,
  FND_ROLE_CONFLICT,
  MISSING_REVISION_HASH,
  PROMPT_INJECTION_LINE,
  SRC_GITHUB,
  SRC_UNSAFE_JS,
  createPhase5WorkspaceFixture,
  type Phase5WorkspaceFixture,
} from "../fixtures/investigation-workspace-fixture.js";
import { buildWorkspaceManifest } from "../fixtures/workspace-fixture.js";

describe("Phase 5 domain services (unit & fixture integration)", () => {
  let fixture: Phase5WorkspaceFixture;
  let adapter: PhomberDataAdapter;
  const activeSignal = new AbortController().signal;

  beforeEach(async () => {
    fixture = await createPhase5WorkspaceFixture();
    adapter = createPhomberAdapter(createWorkspaceReader({ workspaceRoot: fixture.workspaceRoot }));
  });

  afterEach(async () => {
    await fixture.cleanup();
  });

  it("listReports handles sorting, filters, pagination, corrupt skips, empty workspace, and privacy", async () => {
    const { createPrivacyPolicy } = await import("../../src/security/privacy-policy.js");
    const sessionPolicy = createPrivacyPolicy("standard");
    const before = await buildWorkspaceManifest(fixture.workspaceRoot);

    const all = await listReports(
      adapter,
      { sort_by: "updated_at", sort_order: "desc", limit: 1, max_reports_inspected: 200 },
      activeSignal,
      sessionPolicy,
    );
    expect(all.pagination).toMatchObject({ total: 2, returned: 1, has_more: true });
    expect(all.skipped_corrupt_reports).toBe(2); // corrupt JSON + unsupported schema v2.0
    expect(all.reports[0]?.report_id).toBe(CASE_B_ID);

    const page2 = await listReports(
      adapter,
      {
        sort_by: "updated_at",
        sort_order: "desc",
        limit: 1,
        cursor: all.pagination.next_cursor!,
        max_reports_inspected: 200,
      },
      activeSignal,
      sessionPolicy,
    );
    expect(page2.reports[0]?.report_id).toBe(CASE_A_ID);
    // listRevisionHashes enumerates safe <sha256>.json filenames without reading contents;
    // SHA-256 verification runs when loading a revision via get_report / compare_report_versions.
    expect(page2.reports[0]?.counts.revisions).toBe(3);
    expect(page2.pagination.has_more).toBe(false);

    // Deleted report never appears; dummy secrets never leak.
    const raw = JSON.stringify({ all, page2 });
    expect(raw).not.toContain(DELETED_CASE_ID);
    expect(raw).not.toContain(DUMMY_SECRET_CREDENTIAL);
    expect(raw).not.toContain(DUMMY_CUSTOM_METADATA_TOKEN);

    // Filter mismatch yields empty results cleanly.
    const filtered = await listReports(
      adapter,
      {
        status: "interrupted",
        sort_by: "updated_at",
        sort_order: "desc",
        limit: 10,
        max_reports_inspected: 200,
      },
      activeSignal,
    );
    expect(filtered.reports).toEqual([]);
    expect(filtered.pagination.total).toBe(0);

    // Invalid date range rejected.
    await expect(
      listReports(
        adapter,
        {
          updated_after: "2026-12-01T00:00:00.000Z",
          updated_before: "2026-11-01T00:00:00.000Z",
          sort_by: "updated_at",
          sort_order: "desc",
          limit: 10,
          max_reports_inspected: 200,
        },
        activeSignal,
      ),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });

    // Empty valid workspace returns empty list (distinct from missing workspace).
    const emptyAdapter = createPhomberAdapter(
      createWorkspaceReader({ workspaceRoot: fixture.emptyWorkspaceRoot }),
    );
    const emptyRes = await listReports(
      emptyAdapter,
      { sort_by: "updated_at", sort_order: "desc", limit: 10, max_reports_inspected: 50 },
      activeSignal,
    );
    expect(emptyRes.reports).toEqual([]);
    expect(emptyRes.skipped_corrupt_reports).toBe(0);

    // Missing workspace throws WORKSPACE_NOT_FOUND.
    const missingAdapter = createPhomberAdapter(
      createWorkspaceReader({ workspaceRoot: `${fixture.baseDir}/no-such-ws` }),
    );
    await expect(
      listReports(
        missingAdapter,
        { sort_by: "updated_at", sort_order: "desc", limit: 10, max_reports_inspected: 50 },
        activeSignal,
      ),
    ).rejects.toMatchObject({ code: "WORKSPACE_NOT_FOUND" });

    // Bounded inspection flag.
    const capped = await listReports(
      adapter,
      { sort_by: "updated_at", sort_order: "desc", limit: 10, max_reports_inspected: 1 },
      activeSignal,
    );
    expect(capped.scan_incomplete).toBe(true);
    expect(capped.reports_not_inspected).toBeGreaterThan(0);

    const after = await buildWorkspaceManifest(fixture.workspaceRoot);
    expect(after).toEqual(before);
  });

  it("getReportSummary projects allowlisted fields, omits portrait/secrets/unsafe URLs, and reads verified revisions", async () => {
    const summary = await getReportSummary(
      adapter,
      {
        report_id: CASE_A_ID,
        sections: ["overview", "findings", "sources", "article_outline", "warnings", "plan"],
        findings_limit: 25,
        sources_limit: 25,
      },
      activeSignal,
    );

    expect(summary.report_id).toBe(CASE_A_ID);
    expect(summary.is_historical_revision).toBe(false);
    expect(summary.integrity.hash_verified).toBeNull();
    expect(summary.available_revisions.integrity_verified_on_list).toBe(false);
    expect(summary.available_revisions.hashes).toEqual(
      [CORRUPTED_REVISION_HASH, fixture.revision1Hash, fixture.revision2Hash].sort(),
    );
    expect(summary.overview?.has_portrait).toBe(true);
    expect(summary.sources?.find((s) => s.id === SRC_UNSAFE_JS)?.url).toBeNull();
    expect(summary.sources?.find((s) => s.id === SRC_UNSAFE_JS)?.unsafe_url_omitted).toBe(true);

    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain("data:image/png;base64");
    expect(serialized).not.toContain(DUMMY_EMAIL_IN_TEXT);
    expect(serialized).not.toContain(DUMMY_API_KEY_IN_TEXT);
    expect(serialized).not.toContain(DUMMY_QUERY_SECRET);
    expect(serialized).not.toContain(DUMMY_CUSTOM_METADATA_TOKEN);
    expect(serialized).not.toContain("javascript:alert");
    expect(serialized).not.toContain(fixture.workspaceRoot);

    const revSummary = await getReportSummary(
      adapter,
      {
        report_id: CASE_A_ID,
        revision_hash: fixture.revision1Hash,
        sections: ["overview", "findings"],
        findings_limit: 10,
        sources_limit: 10,
      },
      activeSignal,
    );
    expect(revSummary.is_historical_revision).toBe(true);
    expect(revSummary.integrity.hash_verified).toBe(true);
    expect(revSummary.findings?.[0]?.value).toBe("Northwind Old Lab");

    await expect(
      getReportSummary(
        adapter,
        {
          report_id: CASE_A_ID,
          revision_hash: CORRUPTED_REVISION_HASH,
          sections: ["overview"],
          findings_limit: 10,
          sources_limit: 10,
        },
        activeSignal,
      ),
    ).rejects.toMatchObject({ code: "INTEGRITY_MISMATCH" });

    await expect(
      getReportSummary(
        adapter,
        {
          report_id: CASE_A_ID,
          revision_hash: MISSING_REVISION_HASH,
          sections: ["overview"],
          findings_limit: 10,
          sources_limit: 10,
        },
        activeSignal,
      ),
    ).rejects.toMatchObject({ code: "REPORT_NOT_FOUND" });
  });

  it("getEvidence preserves conflicting/rejected/stale status, masks secrets, and labels untrusted text", async () => {
    const res = await getEvidence(
      adapter,
      {
        report_id: CASE_A_ID,
        stale_reviews_only: false,
        max_excerpt_chars: 800,
        limit: 20,
      },
      activeSignal,
    );

    expect(res.pagination.total).toBe(4);
    const companyEv = res.items.find((item) => item.evidence_id === EV_COMPANY)!;
    expect(companyEv.trust_boundary).toBe("untrusted_external_data");
    expect(companyEv.finding.assessment.stale_reviews).toBe(1);
    expect(companyEv.excerpt).toContain(PROMPT_INJECTION_LINE);
    expect(companyEv.excerpt).not.toContain("\u202e");
    expect(companyEv.excerpt).not.toContain("\u200b");
    expect(companyEv.excerpt).not.toContain(DUMMY_EMAIL_IN_TEXT);
    expect(companyEv.excerpt).not.toContain(DUMMY_PHONE_IN_TEXT);
    expect(companyEv.excerpt).not.toContain(DUMMY_API_KEY_IN_TEXT);

    const rejected = await getEvidence(
      adapter,
      {
        report_id: CASE_A_ID,
        review_status: "rejected",
        stale_reviews_only: false,
        max_excerpt_chars: 800,
        limit: 20,
      },
      activeSignal,
    );
    expect(rejected.items).toHaveLength(1);
    expect(rejected.items[0]?.finding.id).toBe(FND_LOCATION_REJECTED);
    expect(rejected.items[0]?.finding.assessment.identity).toBe("different");

    const roleFiltered = await getEvidence(
      adapter,
      {
        report_id: CASE_A_ID,
        finding_id: FND_ROLE_CONFLICT,
        stale_reviews_only: false,
        max_excerpt_chars: 800,
        limit: 20,
      },
      activeSignal,
    );
    expect(roleFiltered.items).toHaveLength(2);
    expect(roleFiltered.items[0]?.finding.status).toBe("conflicting");
  });

  it("getCitations distinguishes exact_quote, recorded_reference, and unsupported_or_unavailable deterministically", async () => {
    const first = await getCitations(
      adapter,
      { report_id: CASE_A_ID, origin: "all", include_quarantined: true, limit: 50 },
      activeSignal,
    );
    const second = await getCitations(
      adapter,
      { report_id: CASE_A_ID, origin: "all", include_quarantined: true, limit: 50 },
      activeSignal,
    );
    expect(first).toEqual(second);

    expect(
      first.citations.some((c) => c.support_kind === "exact_quote" && c.quote_exact_match === true),
    ).toBe(true);
    expect(first.citations.some((c) => c.support_kind === "recorded_reference")).toBe(true);
    expect(first.citations.some((c) => c.support_kind === "unsupported_or_unavailable")).toBe(true);
    expect(first.sources.find((s) => s.source_id === SRC_UNSAFE_JS)?.url).toBeNull();
    expect(first.quarantined_count).toBeGreaterThanOrEqual(1);
    expect(first.sources.every((s) => s.citation_number >= 1)).toBe(true);

    // Default excludes quarantined citations.
    const safeOnly = await getCitations(
      adapter,
      { report_id: CASE_A_ID, origin: "all", include_quarantined: false, limit: 50 },
      activeSignal,
    );
    expect(safeOnly.citations.every((c) => c.eligible_for_article)).toBe(true);
    expect(safeOnly.citations.length).toBeLessThan(first.citations.length);

    // Source filter returns only matching citations.
    const bySource = await getCitations(
      adapter,
      {
        report_id: CASE_A_ID,
        origin: "finding",
        source_id: SRC_GITHUB,
        include_quarantined: false,
        limit: 50,
      },
      activeSignal,
    );
    expect(bySource.citations.every((c) => c.source_ids.includes(SRC_GITHUB))).toBe(true);
  });

  it("searchReports supports Unicode NFKC literal search, excludes rejected/metadata/deleted, and respects limits", async () => {
    expect(tokenizeSearchQuery("  Northwind   ｎｏｒｔｈｗｉｎｄ  Robotics ")).toEqual([
      "northwind",
      "robotics",
    ]);
    expect(() =>
      tokenizeSearchQuery(Array.from({ length: 31 }, (_, i) => `t${i}`).join(" ")),
    ).toThrowError(expect.objectContaining({ code: "INVALID_INPUT" }));

    const hits = await searchReports(
      adapter,
      {
        query: "ｎｏｒｔｈｗｉｎｄ robotics",
        match_mode: "all_terms",
        scopes: ["subject", "findings", "evidence", "article", "sources"],
        exclude_rejected: true,
        max_snippets_per_report: 2,
        max_reports_inspected: 50,
        limit: 10,
      },
      activeSignal,
    );
    expect(hits.results.map((r) => r.report_id).sort()).toEqual([CASE_A_ID, CASE_B_ID].sort());
    expect(hits.skipped_corrupt_reports).toBe(2);

    // Rejected finding excluded by default.
    const rejectedHidden = await searchReports(
      adapter,
      {
        query: "RejectedTown",
        match_mode: "all_terms",
        scopes: ["findings", "evidence"],
        exclude_rejected: true,
        max_snippets_per_report: 2,
        max_reports_inspected: 50,
        limit: 10,
      },
      activeSignal,
    );
    expect(rejectedHidden.results).toEqual([]);
    expect(rejectedHidden.excluded_quarantined_matches).toBeGreaterThanOrEqual(1);

    // Custom/metadata secret token is never searchable.
    const metadataSearch = await searchReports(
      adapter,
      {
        query: DUMMY_CUSTOM_METADATA_TOKEN,
        match_mode: "all_terms",
        scopes: ["subject", "findings", "evidence", "article", "sources"],
        exclude_rejected: false,
        max_snippets_per_report: 2,
        max_reports_inspected: 50,
        limit: 10,
      },
      activeSignal,
    );
    expect(metadataSearch.results).toEqual([]);

    // Regex metacharacters treated literally without throwing.
    const regexChars = await searchReports(
      adapter,
      {
        query: "([a-z]+)*$",
        match_mode: "all_terms",
        scopes: ["findings"],
        exclude_rejected: true,
        max_snippets_per_report: 1,
        max_reports_inspected: 50,
        limit: 10,
      },
      activeSignal,
    );
    expect(regexChars.results).toEqual([]);

    // Unicode subject name search works.
    const unicode = await searchReports(
      adapter,
      {
        query: "jördan エグザンプル",
        match_mode: "all_terms",
        scopes: ["subject"],
        exclude_rejected: true,
        max_snippets_per_report: 1,
        max_reports_inspected: 50,
        limit: 10,
      },
      activeSignal,
    );
    expect(unicode.results.map((r) => r.report_id)).toEqual([CASE_B_ID]);

    // Partial scan reported when max_reports_inspected is lower than report count.
    const partial = await searchReports(
      adapter,
      {
        query: "Northwind",
        match_mode: "all_terms",
        scopes: ["subject", "findings"],
        exclude_rejected: true,
        max_snippets_per_report: 1,
        max_reports_inspected: 1,
        limit: 10,
      },
      activeSignal,
    );
    expect(partial.partial_results).toBe(true);
    expect(partial.reports_not_inspected).toBeGreaterThan(0);

    // Pre-aborted signal returns REQUEST_CANCELLED.
    const cancelled = new AbortController();
    cancelled.abort();
    await expect(
      searchReports(
        adapter,
        {
          query: "Northwind",
          match_mode: "all_terms",
          scopes: ["subject"],
          exclude_rejected: true,
          max_snippets_per_report: 1,
          max_reports_inspected: 50,
          limit: 10,
        },
        cancelled.signal,
      ),
    ).rejects.toMatchObject({ code: "REQUEST_CANCELLED" });
  });

  it("compareReportVersions compares revisions vs current, distinguishes value/metadata/evidence changes, and rejects cross-report diffs", async () => {
    const revDiff = await compareReportVersions(
      adapter,
      {
        before: { report_id: CASE_A_ID, revision_hash: fixture.revision1Hash },
        after: { report_id: CASE_A_ID, revision_hash: fixture.revision2Hash },
        dimensions: ["findings", "sources", "evidence", "reviews", "status", "input", "article"],
        include_values: true,
        limit: 25,
      },
      activeSignal,
    );

    expect(revDiff.summary.findings.changed).toBe(1);
    const findingChange = revDiff.changes.find(
      (c) => c.dimension === "findings" && c.key === FND_COMPANY,
    )!;
    expect(findingChange.changed_aspects).toEqual([
      "value_changed",
      "metadata_changed",
      "evidence_changed",
    ]);

    const revToCurrent = await compareReportVersions(
      adapter,
      {
        before: { report_id: CASE_A_ID, revision_hash: fixture.revision1Hash },
        after: { report_id: CASE_A_ID },
        dimensions: ["findings", "sources", "evidence", "reviews", "status", "input", "article"],
        include_values: true,
        limit: 25,
      },
      activeSignal,
    );
    expect(revToCurrent.summary.status_changed).toBe(true);
    expect(revToCurrent.summary.findings.added).toBe(3);
    expect(revToCurrent.summary.sources.added).toBe(3);
    expect(revToCurrent.summary.reviews.added).toBe(2);
    expect(revToCurrent.summary.reviews.newly_stale).toBe(1);
    expect(JSON.stringify(revToCurrent)).not.toContain(DUMMY_EMAIL_IN_TEXT);
    expect(JSON.stringify(revToCurrent)).not.toContain(DUMMY_CUSTOM_METADATA_TOKEN);

    // Same revision short-circuits cleanly with zero differences.
    const identical = await compareReportVersions(
      adapter,
      {
        before: { report_id: CASE_A_ID, revision_hash: fixture.revision1Hash },
        after: { report_id: CASE_A_ID, revision_hash: fixture.revision1Hash },
        dimensions: ["findings"],
        include_values: false,
        limit: 25,
      },
      activeSignal,
    );
    expect(identical.changes).toEqual([]);
    expect(identical.summary.findings.unchanged).toBe(1);

    // Cross-report comparison explicitly rejected.
    await expect(
      compareReportVersions(
        adapter,
        {
          before: { report_id: CASE_A_ID },
          after: { report_id: CASE_B_ID },
          dimensions: ["findings"],
          include_values: false,
          limit: 25,
        },
        activeSignal,
      ),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });

    // Corrupted revision rejected with INTEGRITY_MISMATCH.
    await expect(
      compareReportVersions(
        adapter,
        {
          before: { report_id: CASE_A_ID, revision_hash: CORRUPTED_REVISION_HASH },
          after: { report_id: CASE_A_ID },
          dimensions: ["findings"],
          include_values: false,
          limit: 25,
        },
        activeSignal,
      ),
    ).rejects.toMatchObject({ code: "INTEGRITY_MISMATCH" });

    // Reverse direction (current -> rev1) exercises removed findings, sources, evidence, and reviews.
    const reverseDiff = await compareReportVersions(
      adapter,
      {
        before: { report_id: CASE_A_ID },
        after: { report_id: CASE_A_ID, revision_hash: fixture.revision1Hash },
        dimensions: ["findings", "sources", "evidence", "reviews", "status", "input", "article"],
        include_values: false,
        limit: 2,
      },
      activeSignal,
    );
    expect(reverseDiff.summary.findings.removed).toBe(3);
    expect(reverseDiff.summary.sources.removed).toBe(3);
    expect(reverseDiff.summary.evidence.removed).toBe(3);
    expect(reverseDiff.summary.reviews.removed).toBe(2);
    expect(reverseDiff.pagination.has_more).toBe(true);
    expect(reverseDiff.changes[0]?.before_summary).toBeUndefined();

    // Cancelled diff returns REQUEST_CANCELLED.
    const aborted = new AbortController();
    aborted.abort();
    await expect(
      compareReportVersions(
        adapter,
        {
          before: { report_id: CASE_A_ID },
          after: { report_id: CASE_A_ID, revision_hash: fixture.revision1Hash },
          dimensions: ["findings"],
          include_values: true,
          limit: 10,
        },
        aborted.signal,
      ),
    ).rejects.toMatchObject({ code: "REQUEST_CANCELLED" });
  });

  it("exercises trust fallbacks, sorting/filtering options, legacy paragraphs, and cancellation across all services", async () => {
    // listReports: all sort modes, asc order, depth/subject_type/date filters, cancellation.
    for (const sortBy of ["created_at", "name", "source_count", "finding_count"] as const) {
      const sorted = await listReports(
        adapter,
        {
          sort_by: sortBy,
          sort_order: "asc",
          depth: "standard",
          subject_type: "person",
          updated_after: "2026-11-01T00:00:00.000Z",
          updated_before: "2026-12-01T00:00:00.000Z",
          limit: 10,
          max_reports_inspected: 50,
        },
        activeSignal,
      );
      expect(sorted.reports.map((r) => r.report_id)).toEqual([CASE_A_ID]);
    }

    // getReportSummary on report without AI section returns article_outline: null.
    const caseBSummary = await getReportSummary(
      adapter,
      {
        report_id: CASE_B_ID,
        sections: ["overview", "findings", "sources", "article_outline", "warnings", "plan"],
        findings_limit: 1,
        sources_limit: 1,
      },
      activeSignal,
    );
    expect(caseBSummary.article_outline).toBeNull();
    expect(caseBSummary.available_revisions.hashes).toEqual([]);

    // getEvidence: revision_hash, evidence_id/ids, source_id, adapter, category, identity_status, stale_reviews_only.
    const evFiltered = await getEvidence(
      adapter,
      {
        report_id: CASE_A_ID,
        evidence_id: EV_COMPANY,
        evidence_ids: [EV_COMPANY],
        source_id: SRC_GITHUB,
        adapter: "github",
        category: "professional",
        identity_status: "supplied-resource",
        stale_reviews_only: true,
        max_excerpt_chars: 120,
        limit: 10,
      },
      activeSignal,
    );
    expect(evFiltered.items).toHaveLength(1);
    expect(evFiltered.items[0]?.excerpt_truncated).toBe(true);

    const evRevision = await getEvidence(
      adapter,
      {
        report_id: CASE_A_ID,
        revision_hash: fixture.revision1Hash,
        stale_reviews_only: false,
        max_excerpt_chars: 500,
        limit: 10,
      },
      activeSignal,
    );
    expect(evRevision.is_historical_revision).toBe(true);
    expect(evRevision.items).toHaveLength(1);

    // getCitations: finding_id filter, revision_hash, and pagination.
    const citByFinding = await getCitations(
      adapter,
      {
        report_id: CASE_A_ID,
        finding_id: FND_COMPANY,
        origin: "all",
        include_quarantined: false,
        limit: 2,
      },
      activeSignal,
    );
    expect(citByFinding.pagination.has_more).toBe(true);
    const citRev = await getCitations(
      adapter,
      {
        report_id: CASE_A_ID,
        revision_hash: fixture.revision1Hash,
        origin: "all",
        include_quarantined: true,
        limit: 10,
      },
      activeSignal,
    );
    expect(citRev.is_historical_revision).toBe(true);

    // searchReports: any_term, status/depth filters, max_snippets_per_report: 0, exclude_rejected: false.
    const anyHits = await searchReports(
      adapter,
      {
        query: "RejectedTown NonExistentToken",
        match_mode: "any_term",
        scopes: ["findings", "evidence", "sources", "article"],
        status: "complete",
        depth: "standard",
        exclude_rejected: false,
        max_snippets_per_report: 0,
        max_reports_inspected: 50,
        limit: 10,
      },
      activeSignal,
    );
    expect(anyHits.results.map((r) => r.report_id)).toEqual([CASE_A_ID]);
    expect(anyHits.results[0]?.snippets).toEqual([]);

    // trust.ts direct edge cases (missing finding + subject label fallback to report ID).
    const loadedA = await adapter.getInvestigation(CASE_A_ID);
    const missingCheck = evaluateEvidenceArticleEligibility(loadedA.document, {
      id: "ev-orphan",
      finding_id: "nonexistent-finding",
      source_id: SRC_GITHUB,
      excerpt: "x",
      retrieved_at: "2026-11-18T09:00:00.000Z",
    });
    expect(missingCheck).toEqual({ eligible: false, reason: "missing-finding" });

    const labelFallback = deriveSubjectDisplayLabel({
      ...loadedA.document,
      input: { schema_version: "1.0", subject: {} },
    });
    expect(labelFallback).toBe(CASE_A_ID);

    // Cancellation checks for listReports, getReportSummary, getEvidence, getCitations.
    const aborted = new AbortController();
    aborted.abort();
    await expect(
      listReports(
        adapter,
        { sort_by: "updated_at", sort_order: "desc", limit: 10, max_reports_inspected: 50 },
        aborted.signal,
      ),
    ).rejects.toMatchObject({ code: "REQUEST_CANCELLED" });
    await expect(
      getReportSummary(
        adapter,
        { report_id: CASE_A_ID, sections: ["overview"], findings_limit: 5, sources_limit: 5 },
        aborted.signal,
      ),
    ).rejects.toMatchObject({ code: "REQUEST_CANCELLED" });
    await expect(
      getEvidence(
        adapter,
        { report_id: CASE_A_ID, stale_reviews_only: false, max_excerpt_chars: 500, limit: 10 },
        aborted.signal,
      ),
    ).rejects.toMatchObject({ code: "REQUEST_CANCELLED" });
    await expect(
      getCitations(
        adapter,
        { report_id: CASE_A_ID, origin: "all", include_quarantined: false, limit: 10 },
        aborted.signal,
      ),
    ).rejects.toMatchObject({ code: "REQUEST_CANCELLED" });
  });

  it("handles legacy paragraphs, origin filters, non-matching filters, source/evidence changes, and key-order invariance", async () => {
    const { mkdir, writeFile } = await import("node:fs/promises");
    const pathMod = await import("node:path");
    const { canonicalJSON, contentHash } = await import("../../src/domain/integrity.js");

    const legacyId = "legacy-para-case-00000000-0000-4000-8000-000000000009";
    const legacyDir = pathMod.join(fixture.workspaceRoot, "reports", legacyId);
    await mkdir(pathMod.join(legacyDir, "revisions"), { recursive: true });

    const legacyDoc = {
      schema_version: "1.0",
      id: legacyId,
      created_at: "2026-11-18T09:00:00.000Z",
      updated_at: "2026-11-18T09:05:00.000Z",
      status: "complete",
      input: { schema_version: "1.0", subject: { name: "Legacy Case" } },
      findings: [
        {
          id: "5000000000000001",
          category: "bio",
          field: "note",
          value: "Alpha",
          status: "verified",
          source_ids: ["6000000000000001"],
          confidence: { score: null, explanation: "Exact." },
          identity: "anchored",
        },
      ],
      sources: [
        {
          id: "6000000000000001",
          adapter: "web",
          url: "https://example.org/legacy",
          retrieved_at: "2026-11-18T09:01:00.000Z",
          status: "ok",
        },
      ],
      evidence: [
        {
          id: "7000000000000001",
          finding_id: "5000000000000001",
          source_id: "6000000000000001",
          excerpt: "Legacy excerpt Alpha",
          retrieved_at: "2026-11-18T09:01:00.000Z",
        },
      ],
      connections: [],
      timeline: [],
      plan: [],
      warnings: [],
      summary: "Legacy paragraphs-only report.",
      depth: "quick",
      ai: {
        model: "deepseek-flash",
        status: "complete",
        limitations: [],
        sections: [
          {
            title: "Summary",
            paragraphs: [{ text: "Legacy Alpha note.", evidence_ids: ["7000000000000001"] }],
          },
        ],
      },
    };

    // Reorder keys in revision JSON to prove key-order invariance produces zero false diffs.
    const reorderedRevHash = contentHash(legacyDoc);
    const reorderedJson = JSON.stringify({
      depth: legacyDoc.depth,
      summary: legacyDoc.summary,
      warnings: legacyDoc.warnings,
      plan: legacyDoc.plan,
      timeline: legacyDoc.timeline,
      connections: legacyDoc.connections,
      evidence: legacyDoc.evidence,
      sources: legacyDoc.sources,
      findings: legacyDoc.findings,
      input: { subject: legacyDoc.input.subject, schema_version: legacyDoc.input.schema_version },
      status: legacyDoc.status,
      updated_at: legacyDoc.updated_at,
      created_at: legacyDoc.created_at,
      id: legacyDoc.id,
      schema_version: legacyDoc.schema_version,
      ai: legacyDoc.ai,
    });
    await writeFile(
      pathMod.join(legacyDir, "investigation.json"),
      JSON.stringify(legacyDoc),
      "utf8",
    );
    await writeFile(
      pathMod.join(legacyDir, "revisions", `${reorderedRevHash}.json`),
      reorderedJson,
      "utf8",
    );

    // Revision with changed source status & evidence excerpt.
    const modifiedRev = {
      ...legacyDoc,
      sources: [{ ...legacyDoc.sources[0]!, status: "unavailable" as const }],
      evidence: [{ ...legacyDoc.evidence[0]!, excerpt: "Updated excerpt Alpha" }],
      findings: [{ ...legacyDoc.findings[0]!, value: "Beta" }],
    };
    const modifiedRevHash = contentHash(modifiedRev);
    await writeFile(
      pathMod.join(legacyDir, "revisions", `${modifiedRevHash}.json`),
      canonicalJSON(modifiedRev),
      "utf8",
    );

    // Key-order-only revision matches digest with zero differences.
    const noDiff = await compareReportVersions(
      adapter,
      {
        before: { report_id: legacyId, revision_hash: reorderedRevHash },
        after: { report_id: legacyId },
        dimensions: ["findings", "sources", "evidence", "reviews", "status", "input", "article"],
        include_values: true,
        limit: 25,
      },
      activeSignal,
    );
    expect(noDiff.changes).toEqual([]);

    // Source/evidence modification detected distinctly.
    const modDiff = await compareReportVersions(
      adapter,
      {
        before: { report_id: legacyId, revision_hash: modifiedRevHash },
        after: { report_id: legacyId },
        dimensions: ["findings", "sources", "evidence", "reviews", "status", "input", "article"],
        include_values: true,
        limit: 25,
      },
      activeSignal,
    );
    expect(modDiff.summary.sources.changed).toBe(1);
    expect(modDiff.summary.evidence.changed).toBe(1);
    expect(modDiff.summary.findings.changed).toBe(1);

    // Legacy paragraphs[] works in both getCitations and searchReports.
    const legacyCit = await getCitations(
      adapter,
      { report_id: legacyId, origin: "article", include_quarantined: false, limit: 10 },
      activeSignal,
    );
    expect(legacyCit.citations).toHaveLength(1);
    const legacySearch = await searchReports(
      adapter,
      {
        query: "Legacy Alpha",
        match_mode: "all_terms",
        scopes: ["article"],
        exclude_rejected: true,
        max_snippets_per_report: 2,
        max_reports_inspected: 50,
        limit: 10,
      },
      activeSignal,
    );
    expect(legacySearch.results.map((r) => r.report_id)).toContain(legacyId);

    // Origin filter on portrait + non-matching evidence filters return clean empty sets.
    const portraitCit = await getCitations(
      adapter,
      { report_id: CASE_A_ID, origin: "portrait", include_quarantined: false, limit: 10 },
      activeSignal,
    );
    expect(portraitCit.citations).toHaveLength(1);

    const noEv = await getEvidence(
      adapter,
      {
        report_id: CASE_A_ID,
        source_id: "nonexistent",
        adapter: "nonexistent",
        category: "nonexistent",
        review_status: "accepted",
        stale_reviews_only: false,
        max_excerpt_chars: 500,
        limit: 10,
      },
      activeSignal,
    );
    expect(noEv.items).toEqual([]);
  });

  it("covers remaining defensive branches across report, evidence, search, and diff services", async () => {
    const { WorkspaceError } = await import("../../src/errors/workspace-error.js");
    const { mkdir, writeFile } = await import("node:fs/promises");
    const pathMod = await import("node:path");
    const { contentHash } = await import("../../src/domain/integrity.js");
    const { createPrivacyPolicy } = await import("../../src/security/privacy-policy.js");

    // 1. report-service: non-skippable error rethrown; revision list error rethrown; invalid updated_at & date/subject/depth filters.
    const denyAdapter = createPhomberAdapter({
      listReportIds: () => Promise.resolve([CASE_A_ID]),
      listRevisionHashes: () => Promise.reject(new WorkspaceError("PERMISSION_DENIED", "denied")),
      readInvestigation: () => Promise.reject(new WorkspaceError("PERMISSION_DENIED", "denied")),
      readRevision: () => Promise.reject(new WorkspaceError("PERMISSION_DENIED", "denied")),
      readSnapshot: () => Promise.reject(new WorkspaceError("PERMISSION_DENIED", "denied")),
    });
    await expect(
      listReports(
        denyAdapter,
        { sort_by: "updated_at", sort_order: "desc", limit: 10, max_reports_inspected: 10 },
        activeSignal,
      ),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

    await expect(
      searchReports(
        denyAdapter,
        {
          query: "Northwind",
          match_mode: "all_terms",
          scopes: ["subject"],
          exclude_rejected: true,
          max_snippets_per_report: 1,
          max_reports_inspected: 10,
          limit: 10,
        },
        activeSignal,
      ),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

    const realReader = createWorkspaceReader({ workspaceRoot: fixture.workspaceRoot });
    const revDenyAdapter = createPhomberAdapter({
      listReportIds: () => Promise.resolve([CASE_A_ID]),
      listRevisionHashes: () => Promise.reject(new WorkspaceError("PERMISSION_DENIED", "denied")),
      readInvestigation: (id) => realReader.readInvestigation(id),
      readRevision: (id, hash) => realReader.readRevision(id, hash),
      readSnapshot: (id, hash) => realReader.readSnapshot(id, hash),
    });
    await expect(
      listReports(
        revDenyAdapter,
        { sort_by: "updated_at", sort_order: "desc", limit: 10, max_reports_inspected: 10 },
        activeSignal,
      ),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

    // Non-WorkspaceError rethrow in listReports & searchReports.
    const boomAdapter = createPhomberAdapter({
      listReportIds: () => Promise.resolve([CASE_A_ID]),
      listRevisionHashes: () => Promise.resolve([]),
      readInvestigation: () => Promise.reject(new Error("unexpected boom")),
      readRevision: () => Promise.reject(new Error("unexpected boom")),
      readSnapshot: () => Promise.reject(new Error("unexpected boom")),
    });
    await expect(
      listReports(
        boomAdapter,
        { sort_by: "updated_at", sort_order: "desc", limit: 10, max_reports_inspected: 10 },
        activeSignal,
      ),
    ).rejects.toThrow("unexpected boom");
    await expect(
      searchReports(
        boomAdapter,
        {
          query: "Northwind",
          match_mode: "all_terms",
          scopes: ["subject"],
          exclude_rejected: true,
          max_snippets_per_report: 1,
          max_reports_inspected: 10,
          limit: 10,
        },
        activeSignal,
      ),
    ).rejects.toThrow("unexpected boom");

    // Skippable listRevisionHashes error yields revisionCount 0.
    const revSkipAdapter = createPhomberAdapter({
      listReportIds: () => Promise.resolve([CASE_A_ID]),
      listRevisionHashes: () => Promise.reject(new WorkspaceError("REPORT_NOT_FOUND", "missing")),
      readInvestigation: (id) => realReader.readInvestigation(id),
      readRevision: (id, hash) => realReader.readRevision(id, hash),
      readSnapshot: (id, hash) => realReader.readSnapshot(id, hash),
    });
    const revZero = await listReports(
      revSkipAdapter,
      { sort_by: "updated_at", sort_order: "desc", limit: 10, max_reports_inspected: 10 },
      activeSignal,
    );
    expect(revZero.reports[0]?.counts.revisions).toBe(0);

    // Filter misses: depth, subject_type, updated_after, updated_before.
    expect(
      (
        await listReports(
          adapter,
          {
            depth: "deep",
            sort_by: "updated_at",
            sort_order: "desc",
            limit: 10,
            max_reports_inspected: 50,
          },
          activeSignal,
        )
      ).reports,
    ).toEqual([]);
    expect(
      (
        await listReports(
          adapter,
          {
            subject_type: "nonexistent-type",
            sort_by: "updated_at",
            sort_order: "desc",
            limit: 10,
            max_reports_inspected: 50,
          },
          activeSignal,
        )
      ).reports,
    ).toEqual([]);
    expect(
      (
        await listReports(
          adapter,
          {
            updated_after: "2099-01-01T00:00:00.000Z",
            sort_by: "updated_at",
            sort_order: "desc",
            limit: 10,
            max_reports_inspected: 50,
          },
          activeSignal,
        )
      ).reports,
    ).toEqual([]);
    expect(
      (
        await listReports(
          adapter,
          {
            updated_before: "2020-01-01T00:00:00.000Z",
            sort_by: "updated_at",
            sort_order: "desc",
            limit: 10,
            max_reports_inspected: 50,
          },
          activeSignal,
        )
      ).reports,
    ).toEqual([]);

    // Mid-loop cancellation in listReports & searchReports & compareReportVersions.
    let calls = 0;
    const midAbort = new AbortController();
    const midAbortAdapter = createPhomberAdapter({
      listReportIds: () => Promise.resolve([CASE_A_ID, CASE_B_ID]),
      listRevisionHashes: (id) => realReader.listRevisionHashes(id),
      readInvestigation: async (id) => {
        calls += 1;
        if (calls === 1) {
          midAbort.abort();
        }
        return realReader.readInvestigation(id);
      },
      readRevision: async (id, hash) => {
        midAbort.abort();
        return realReader.readRevision(id, hash);
      },
      readSnapshot: (id, hash) => realReader.readSnapshot(id, hash),
    });
    await expect(
      listReports(
        midAbortAdapter,
        { sort_by: "updated_at", sort_order: "desc", limit: 10, max_reports_inspected: 10 },
        midAbort.signal,
      ),
    ).rejects.toMatchObject({ code: "REQUEST_CANCELLED" });

    calls = 0;
    const midAbort2 = new AbortController();
    const midAbortAdapter2 = createPhomberAdapter({
      listReportIds: () => Promise.resolve([CASE_A_ID, CASE_B_ID]),
      listRevisionHashes: (id) => realReader.listRevisionHashes(id),
      readInvestigation: async (id) => {
        calls += 1;
        if (calls === 1) {
          midAbort2.abort();
        }
        return realReader.readInvestigation(id);
      },
      readRevision: (id, hash) => realReader.readRevision(id, hash),
      readSnapshot: (id, hash) => realReader.readSnapshot(id, hash),
    });
    await expect(
      searchReports(
        midAbortAdapter2,
        {
          query: "Northwind",
          match_mode: "all_terms",
          scopes: ["subject"],
          exclude_rejected: true,
          max_snippets_per_report: 1,
          max_reports_inspected: 10,
          limit: 10,
        },
        midAbort2.signal,
      ),
    ).rejects.toMatchObject({ code: "REQUEST_CANCELLED" });

    const midAbort3 = new AbortController();
    const midAbortAdapter3 = createPhomberAdapter({
      listReportIds: () => realReader.listReportIds(),
      listRevisionHashes: (id) => realReader.listRevisionHashes(id),
      readInvestigation: (id) => realReader.readInvestigation(id),
      readRevision: async (id, hash) => {
        midAbort3.abort();
        return realReader.readRevision(id, hash);
      },
      readSnapshot: (id, hash) => realReader.readSnapshot(id, hash),
    });
    await expect(
      compareReportVersions(
        midAbortAdapter3,
        {
          before: { report_id: CASE_A_ID, revision_hash: fixture.revision1Hash },
          after: { report_id: CASE_A_ID },
          dimensions: ["findings"],
          include_values: true,
          limit: 10,
        },
        midAbort3.signal,
      ),
    ).rejects.toMatchObject({ code: "REQUEST_CANCELLED" });

    // Strict-mode subject_type normalization & filtering (organization vs other vs missing).
    const strictPolicy = createPrivacyPolicy("strict");
    const orgId = "org-branch-case-00000000-0000-4000-8000-000000000077";
    const tieId = "tie-branch-case-00000000-0000-4000-8000-000000000078";
    await mkdir(pathMod.join(fixture.workspaceRoot, "reports", orgId, "revisions"), {
      recursive: true,
    });
    await mkdir(pathMod.join(fixture.workspaceRoot, "reports", tieId), { recursive: true });

    const orgDoc = {
      schema_version: "1.0",
      id: orgId,
      created_at: "2026-11-18T11:00:00.000Z",
      updated_at: "2026-11-18T11:00:00.000Z",
      status: "complete",
      input: { schema_version: "1.0", subject: { name: "TieOrg", type: "organization" } },
      findings: [
        {
          id: "8000000000000001",
          category: "bio",
          field: "same",
          value: "SameVal",
          status: "verified",
          source_ids: ["9000000000000001"],
          confidence: { score: 0.9, explanation: "Unchanged." },
          identity: "provided",
        },
        {
          id: "8000000000000002",
          category: "bio",
          field: "note",
          value: "First",
          status: "verified",
          source_ids: ["9000000000000001"],
          confidence: { score: 0.8, explanation: "Changed." },
          identity: "anchored",
        },
      ],
      sources: [
        {
          id: "9000000000000001",
          adapter: "manual",
          url: "javascript:void(0)",
          retrieved_at: "2026-11-18T11:00:00.000Z",
          status: "ok",
        },
      ],
      evidence: [
        {
          id: "a000000000000001",
          finding_id: "8000000000000001",
          source_id: "9000000000000001",
          excerpt: "Investigator supplied note with TieToken",
          retrieved_at: "2026-11-18T11:00:00.000Z",
        },
        {
          id: "a000000000000002",
          finding_id: "8000000000000002",
          source_id: "9000000000000001",
          excerpt: "   ",
          retrieved_at: "2026-11-18T11:00:00.000Z",
        },
      ],
      connections: [],
      timeline: [],
      plan: [],
      warnings: [],
      summary: "Org tie report.",
      depth: "quick",
      ai: {
        model: "synthetic",
        status: "complete",
        limitations: [],
        sections: [
          {
            title: "Blocks",
            blocks: [
              { type: "subheading", title: "Subheading TieToken" },
              {
                type: "list",
                items: [{ text: "List item TieToken", evidence_ids: ["a000000000000001"] }],
              },
              {
                type: "table",
                columns: ["Col"],
                rows: [{ cells: ["Table TieToken"], evidence_ids: ["a000000000000001"] }],
              },
            ],
          },
        ],
      },
    };
    const orgRev = {
      ...orgDoc,
      findings: [orgDoc.findings[0]!, { ...orgDoc.findings[1]!, value: "Second" }],
    };
    const orgRevHash = contentHash(orgRev);
    await writeFile(
      pathMod.join(fixture.workspaceRoot, "reports", orgId, "investigation.json"),
      JSON.stringify(orgDoc),
      "utf8",
    );
    await writeFile(
      pathMod.join(fixture.workspaceRoot, "reports", orgId, "revisions", `${orgRevHash}.json`),
      JSON.stringify(orgRev),
      "utf8",
    );

    const tieDoc = {
      ...orgDoc,
      id: tieId,
      input: { schema_version: "1.0", subject: { name: "TieOrg" } },
      ai: undefined,
    };
    await writeFile(
      pathMod.join(fixture.workspaceRoot, "reports", tieId, "investigation.json"),
      JSON.stringify(tieDoc),
      "utf8",
    );

    // Strict filter by organization finds only organization reports (CASE_B_ID + orgId).
    const strictOrg = await listReports(
      adapter,
      {
        subject_type: "organization",
        sort_by: "updated_at",
        sort_order: "desc",
        limit: 10,
        max_reports_inspected: 50,
      },
      activeSignal,
      strictPolicy,
    );
    expect(strictOrg.reports).toHaveLength(2);
    expect(strictOrg.reports.every((r) => r.subject_type === "organization")).toBe(true);

    // Evidence filter skip branches: adapter mismatch, category mismatch, identity_status mismatch, stale_reviews_only mismatch.
    expect(
      (
        await getEvidence(
          adapter,
          {
            report_id: orgId,
            adapter: "other-adapter",
            stale_reviews_only: false,
            max_excerpt_chars: 200,
            limit: 10,
          },
          activeSignal,
        )
      ).items,
    ).toEqual([]);
    expect(
      (
        await getEvidence(
          adapter,
          {
            report_id: orgId,
            category: "other-category",
            stale_reviews_only: false,
            max_excerpt_chars: 200,
            limit: 10,
          },
          activeSignal,
        )
      ).items,
    ).toEqual([]);
    expect(
      (
        await getEvidence(
          adapter,
          {
            report_id: orgId,
            identity_status: "different",
            stale_reviews_only: false,
            max_excerpt_chars: 200,
            limit: 10,
          },
          activeSignal,
        )
      ).items,
    ).toEqual([]);
    expect(
      (
        await getEvidence(
          adapter,
          {
            report_id: orgId,
            stale_reviews_only: true,
            max_excerpt_chars: 200,
            limit: 10,
          },
          activeSignal,
        )
      ).items,
    ).toEqual([]);

    // Evidence with investigator_input trust boundary + unsafe URL.
    const invEv = await getEvidence(
      adapter,
      {
        report_id: orgId,
        evidence_id: "a000000000000001",
        stale_reviews_only: false,
        max_excerpt_chars: 200,
        limit: 10,
      },
      activeSignal,
    );
    expect(invEv.items[0]?.trust_boundary).toBe("investigator_input");
    expect(invEv.items[0]?.source.unsafe_url_omitted).toBe(true);

    // Search tie-break (same score & updated_at -> report_id ASC) + subheading/list/table/empty-excerpt/unsafe-URL source branches.
    const tieSearch = await searchReports(
      adapter,
      {
        query: "TieOrg",
        match_mode: "all_terms",
        scopes: ["subject", "evidence", "article", "sources"],
        exclude_rejected: true,
        max_snippets_per_report: 2,
        max_reports_inspected: 50,
        limit: 10,
      },
      activeSignal,
    );
    expect(tieSearch.results.map((r) => r.report_id)).toEqual([orgId, tieId]);

    const blockSearch = await searchReports(
      adapter,
      {
        query: "TieToken",
        match_mode: "all_terms",
        scopes: ["article", "evidence"],
        exclude_rejected: false,
        max_snippets_per_report: 5,
        max_reports_inspected: 50,
        limit: 10,
      },
      activeSignal,
    );
    expect(blockSearch.results[0]?.snippets.length).toBeGreaterThanOrEqual(3);

    // Diff with unchanged finding alongside changed finding, plus dimensions omitting findings.
    const partialDiff = await compareReportVersions(
      adapter,
      {
        before: { report_id: orgId, revision_hash: orgRevHash },
        after: { report_id: orgId },
        dimensions: ["findings"],
        include_values: false,
        limit: 10,
      },
      activeSignal,
    );
    expect(partialDiff.summary.findings.unchanged).toBe(1);
    expect(partialDiff.summary.findings.changed).toBe(1);
    expect(partialDiff.changes[0]?.before_summary).toBeUndefined();

    const noFindingDim = await compareReportVersions(
      adapter,
      {
        before: { report_id: orgId, revision_hash: orgRevHash },
        after: { report_id: orgId },
        dimensions: ["status"],
        include_values: true,
        limit: 10,
      },
      activeSignal,
    );
    expect(noFindingDim.changes).toEqual([]);

    // Verify added findings omit values when include_values=false, and removed findings include sanitized values when include_values=true.
    const addedNoVal = await compareReportVersions(
      adapter,
      {
        before: { report_id: CASE_A_ID, revision_hash: fixture.revision1Hash },
        after: { report_id: CASE_A_ID },
        dimensions: ["findings"],
        include_values: false,
        limit: 10,
      },
      activeSignal,
    );
    const addedEntry = addedNoVal.changes.find((c) => c.change_type === "added");
    expect(addedEntry?.after_summary).toBeUndefined();

    const removedWithVal = await compareReportVersions(
      adapter,
      {
        before: { report_id: CASE_A_ID },
        after: { report_id: CASE_A_ID, revision_hash: fixture.revision1Hash },
        dimensions: ["findings"],
        include_values: true,
        limit: 10,
      },
      activeSignal,
    );
    const removedEntry = removedWithVal.changes.find((c) => c.change_type === "removed");
    expect(typeof removedEntry?.before_summary).toBe("string");
    expect(removedEntry?.after_summary).toBeNull();
  });
});
