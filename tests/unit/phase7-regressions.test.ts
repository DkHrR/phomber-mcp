import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod/v4";
import { createPhomberAdapter } from "../../src/adapters/phomber-adapter.js";
import { getCitations } from "../../src/domain/citations-service.js";
import { compareReportVersions } from "../../src/domain/diff-service.js";
import { canonicalJSON, contentHash, findingFingerprint } from "../../src/domain/integrity.js";
import { getReportSummary, listReports } from "../../src/domain/report-service.js";
import { SearchReportsInputSchema, searchReports } from "../../src/domain/search-service.js";
import {
  OPAQUE_REPORT_REF_PATTERN,
  createPrivacyPolicy,
} from "../../src/security/privacy-policy.js";
import { createServerInstance } from "../../src/server.js";
import { createAppDependencies } from "../../src/server/compose.js";
import { ToolRegistry, registerReadOnlyTool } from "../../src/server/register-tool.js";
import { ResourceGuard } from "../../src/server/resource-guard.js";
import { createStderrLogger } from "../../src/utils/logger.js";
import { createWorkspaceReader } from "../../src/workspace/index.js";

const REPORT_1 = "alpha-regression-00000000-0000-4000-8000-000000000001";
const REPORT_2 = "bravo-regression-00000000-0000-4000-8000-000000000002";
const REPORT_3 = "charlie-regress-00000000-0000-4000-8000-000000000003";

describe("Phase 7 defect, privacy, session, and reliability regressions", () => {
  let baseDir: string;
  let workspaceRoot: string;
  let revHash: string;

  beforeEach(async () => {
    baseDir = await mkdtemp(path.join(tmpdir(), "phomber-mcp-p7-"));
    workspaceRoot = path.join(baseDir, "ws");

    const r1Dir = path.join(workspaceRoot, "reports", REPORT_1);
    const r2Dir = path.join(workspaceRoot, "reports", REPORT_2);
    const r3Dir = path.join(workspaceRoot, "reports", REPORT_3);
    await mkdir(path.join(r1Dir, "revisions"), { recursive: true });
    await mkdir(r2Dir, { recursive: true });
    await mkdir(r3Dir, { recursive: true });

    const sharedPrefix = "A".repeat(310);
    const doc1 = {
      schema_version: "1.0",
      id: REPORT_1,
      created_at: "2026-11-10T08:00:00.000Z",
      updated_at: "2026-11-20T08:00:00.000Z",
      status: "complete",
      input: { schema_version: "1.0", subject: { name: "Alpha Subject", type: "person" } },
      findings: [
        {
          id: "f100000000000001",
          category: "bio",
          field: "contact@example.invalid",
          value: "Northwind Primary",
          status: "verified",
          source_ids: ["s100000000000001"],
          confidence: { score: 0.9, explanation: "Source backed." },
          identity: "anchored",
        },
        {
          id: "f100000000000002",
          category: "publications",
          field: "paper",
          value: "Unverified Homonym Paper",
          status: "lead",
          source_ids: ["s100000000000002"],
          confidence: { score: 0.4, explanation: "Crossref name-only." },
          identity: "candidate",
        },
      ],
      sources: [
        {
          id: "s100000000000001",
          adapter: "github",
          url: "https://example.org/alpha",
          retrieved_at: "2026-11-10T08:01:00.000Z",
          status: "ok",
        },
        {
          id: "s100000000000002",
          adapter: "crossref",
          url: "https://api.crossref.org/works/10.1000/p7",
          retrieved_at: "2026-11-10T08:02:00.000Z",
          status: "ok",
        },
      ],
      evidence: [
        {
          id: "e100000000000002",
          finding_id: "f100000000000001",
          source_id: "s100000000000001",
          excerpt: "Evidence B",
          retrieved_at: "2026-11-10T08:01:00.000Z",
        },
        {
          id: "e100000000000001",
          finding_id: "f100000000000001",
          source_id: "s100000000000001",
          excerpt: "Evidence A",
          retrieved_at: "2026-11-10T08:01:30.000Z",
        },
        {
          id: "e100000000000003",
          finding_id: "f100000000000002",
          source_id: "s100000000000002",
          excerpt: "Crossref abstract",
          retrieved_at: "2026-11-10T08:02:00.000Z",
        },
      ],
      connections: [],
      timeline: [],
      plan: [],
      warnings: [],
      summary: "Alpha regression fixture.",
      depth: "standard",
      ai: {
        model: "synthetic",
        status: "complete",
        limitations: ["Contact limit avery@example.invalid"],
        sections: [
          {
            title: "Prefix Collision Check",
            blocks: [
              {
                type: "paragraph",
                text: `${sharedPrefix} SUFFIX_ONE`,
                evidence_ids: ["e100000000000001"],
              },
              {
                type: "paragraph",
                text: `${sharedPrefix} SUFFIX_TWO`,
                evidence_ids: ["e100000000000001"],
              },
            ],
          },
        ],
      },
    };

    // Historical revision with reordered evidence array (same IDs/contents) and modified value.
    const revDoc = {
      ...doc1,
      updated_at: "2026-11-15T08:00:00.000Z",
      findings: [{ ...doc1.findings[0]!, value: "Northwind Prior" }, doc1.findings[1]!],
      evidence: [doc1.evidence[1]!, doc1.evidence[0]!, doc1.evidence[2]!],
    };
    revHash = contentHash(revDoc);

    // Second revision with identical contents to test multiple sorted revisions in listRevisionHashes.
    const rev2Doc = {
      ...doc1,
      updated_at: "2026-11-16T08:00:00.000Z",
    };
    const rev2Hash = contentHash(rev2Doc);

    await writeFile(path.join(r1Dir, "investigation.json"), JSON.stringify(doc1), "utf8");
    await writeFile(
      path.join(r1Dir, "revisions", `${revHash}.json`),
      canonicalJSON(revDoc),
      "utf8",
    );
    await writeFile(
      path.join(r1Dir, "revisions", `${rev2Hash}.json`),
      canonicalJSON(rev2Doc),
      "utf8",
    );

    const doc2 = {
      ...doc1,
      id: REPORT_2,
      created_at: "2026-11-12T08:00:00.000Z",
      updated_at: "2026-11-18T08:00:00.000Z",
      input: { schema_version: "1.0", subject: { name: "Zulu Subject", type: "person" } },
      findings: [doc1.findings[0]!],
      sources: [doc1.sources[0]!],
      evidence: [doc1.evidence[0]!, doc1.evidence[1]!],
      ai: undefined,
    };
    const doc3 = {
      ...doc1,
      id: REPORT_3,
      created_at: "2026-11-11T08:00:00.000Z",
      updated_at: "2026-11-19T08:00:00.000Z",
      input: { schema_version: "1.0", subject: { name: "Beta Subject", type: "person" } },
      findings: [
        doc1.findings[0]!,
        { ...doc1.findings[1]!, id: "f300000000000003" },
        { ...doc1.findings[1]!, id: "f300000000000004" },
      ],
      sources: [doc1.sources[0]!, doc1.sources[1]!],
      evidence: [doc1.evidence[0]!, doc1.evidence[1]!],
      ai: undefined,
    };
    delete (doc2 as { ai?: unknown }).ai;
    delete (doc3 as { ai?: unknown }).ai;
    await writeFile(path.join(r2Dir, "investigation.json"), JSON.stringify(doc2), "utf8");
    await writeFile(path.join(r3Dir, "investigation.json"), JSON.stringify(doc3), "utf8");
  });

  afterEach(async () => {
    await rm(baseDir, { recursive: true, force: true });
  });

  it("fixes citation 300-char prefix collision and filter-scoped quarantined_count", async () => {
    const adapter = createPhomberAdapter(createWorkspaceReader({ workspaceRoot }));
    const signal = new AbortController().signal;

    const articleOnly = await getCitations(
      adapter,
      { report_id: REPORT_1, origin: "article", include_quarantined: true, limit: 20 },
      signal,
    );
    // Distinct suffixes past char 300 must NOT collide during deduplication.
    expect(articleOnly.citations).toHaveLength(2);
    // Article origin has zero quarantined citations (quarantined Crossref item is on finding f2).
    expect(articleOnly.quarantined_count).toBe(0);

    const finding2Only = await getCitations(
      adapter,
      {
        report_id: REPORT_1,
        origin: "finding",
        finding_id: "f100000000000002",
        include_quarantined: true,
        limit: 20,
      },
      signal,
    );
    expect(finding2Only.quarantined_count).toBe(1);
    expect(finding2Only.citations[0]?.quarantine_reason).toBe("unverified-publication-attribution");
  });

  it("applies review and attribution rules to findings without evidence rows", async () => {
    const adapter = createPhomberAdapter(createWorkspaceReader({ workspaceRoot }));
    const signal = new AbortController().signal;
    const doc = (await adapter.getInvestigation(REPORT_3)).document;
    const paper = doc.findings[1]!;
    const second = doc.findings[2]!;
    const file = path.join(workspaceRoot, "reports", REPORT_3, "investigation.json");

    const get = (findingId: string, include = false) =>
      getCitations(
        adapter,
        {
          report_id: REPORT_3,
          origin: "finding",
          finding_id: findingId,
          include_quarantined: include,
          limit: 10,
        },
        signal,
      );

    expect(await get(paper.id)).toMatchObject({ citations: [], quarantined_count: 1 });
    // Same preview and source, but still addressable by its own finding ID.
    const explicit = await get(second.id, true);
    expect(explicit.citations[0]).toMatchObject({
      location: `finding:${second.id}`,
      eligible_for_article: false,
      quarantine_reason: "unverified-publication-attribution",
      support_kind: "unsupported_or_unavailable",
    });

    const input = SearchReportsInputSchema.parse({ query: "Homonym", scopes: ["findings"] });
    const hidden = await searchReports(adapter, input, signal);
    expect(hidden.results.some((hit) => hit.report_id === REPORT_3)).toBe(false);
    const shown = await searchReports(adapter, { ...input, exclude_rejected: false }, signal);
    expect(shown.results.some((hit) => hit.report_id === REPORT_3)).toBe(true);

    const review = {
      id: "review-no-evidence",
      finding_id: paper.id,
      evidence_hash: findingFingerprint(doc, paper),
      decision: "rejected",
      identity: "unresolved",
      reason: "Synthetic review",
      analyst: "Example",
      created_at: doc.updated_at,
    };
    await writeFile(file, JSON.stringify({ ...doc, reviews: [review] }));
    expect((await get(paper.id, true)).citations[0]?.quarantine_reason).toBe("review-rejected");
    expect(
      (await searchReports(adapter, input, signal)).results.some(
        (hit) => hit.report_id === REPORT_3,
      ),
    ).toBe(false);

    // Different-identity finding without linked evidence must also remain quarantined.
    const diffIdentity = { ...review, identity: "different", decision: "needs-review" };
    await writeFile(file, JSON.stringify({ ...doc, reviews: [diffIdentity] }));
    expect((await get(paper.id)).citations).toEqual([]);
    expect((await get(paper.id, true)).citations[0]?.quarantine_reason).toBe("identity-different");
    expect(
      (await searchReports(adapter, input, signal)).results.some(
        (hit) => hit.report_id === REPORT_3,
      ),
    ).toBe(false);

    // Accepted + matched Crossref publication becomes eligible while duplicate-looking second remains quarantined.
    const accepted = { ...review, identity: "matched", decision: "accepted" };
    await writeFile(file, JSON.stringify({ ...doc, reviews: [accepted] }));
    expect((await get(paper.id)).citations[0]?.eligible_for_article).toBe(true);
    expect((await get(second.id)).citations).toEqual([]);

    // Strict-mode search still confirms occurrence via opaque hit while withholding query_terms and snippets.
    const strictPolicy = createPrivacyPolicy("strict");
    const strictHit = await searchReports(adapter, input, signal, strictPolicy);
    expect(strictHit.query_terms).toEqual([]);
    const strictR3 = strictHit.results.find((hit) => hit.matched_scopes.includes("findings"));
    expect(strictR3?.report_id).toMatch(OPAQUE_REPORT_REF_PATTERN);
    expect(strictR3?.snippets).toEqual([]);
  });

  it("avoids double-counting AI limitation redactions in getReportSummary and sorts multi-report lists deterministically", async () => {
    const adapter = createPhomberAdapter(createWorkspaceReader({ workspaceRoot }));
    const signal = new AbortController().signal;

    const summary = await getReportSummary(
      adapter,
      {
        report_id: REPORT_1,
        sections: ["article_outline"],
        findings_limit: 5,
        sources_limit: 5,
      },
      signal,
    );
    // Only 1 email exists inside doc.ai.limitations; must count once, not twice.
    expect(summary.redacted_count).toBe(1);
    expect(summary.limitations).toHaveLength(2);
    expect(summary.article_outline?.limitations).toHaveLength(1);

    // Multi-report sorting covers all sort_by comparators with >=3 items.
    const byCreated = await listReports(
      adapter,
      { sort_by: "created_at", sort_order: "asc", limit: 10, max_reports_inspected: 50 },
      signal,
    );
    expect(byCreated.reports.map((r) => r.report_id)).toEqual([REPORT_1, REPORT_3, REPORT_2]);

    const byName = await listReports(
      adapter,
      { sort_by: "name", sort_order: "asc", limit: 10, max_reports_inspected: 50 },
      signal,
    );
    expect(byName.reports.map((r) => r.name)).toEqual([
      "Alpha Subject",
      "Beta Subject",
      "Zulu Subject",
    ]);

    const bySources = await listReports(
      adapter,
      { sort_by: "source_count", sort_order: "asc", limit: 10, max_reports_inspected: 50 },
      signal,
    );
    expect(bySources.reports[0]?.report_id).toBe(REPORT_2);

    const byFindings = await listReports(
      adapter,
      { sort_by: "finding_count", sort_order: "desc", limit: 10, max_reports_inspected: 50 },
      signal,
    );
    expect(byFindings.reports.map((r) => r.report_id)).toEqual([REPORT_3, REPORT_1, REPORT_2]);

    // Diff sorts multiple evidence records deterministically & sanitizes finding.field directly.
    const diff = await compareReportVersions(
      adapter,
      {
        before: { report_id: REPORT_1, revision_hash: revHash },
        after: { report_id: REPORT_1 },
        dimensions: ["findings"],
        include_values: true,
        limit: 10,
      },
      signal,
    );
    const findingDiff = diff.changes.find((c) => c.key === "f100000000000001");
    expect(findingDiff?.changed_aspects).toEqual(["value_changed"]);
    expect(findingDiff?.summary).not.toContain("contact@example.invalid");
    expect(findingDiff?.summary).toContain("[email redacted]");
  });

  it("isolates strict-mode opaque references across sessions and rejects weakening via tool arguments", async () => {
    const depsA = createAppDependencies({
      configInput: { workspace: { workspaceRoot }, privacyMode: "strict" },
      logger: createStderrLogger("silent"),
    });
    const depsB = createAppDependencies({
      configInput: { workspace: { workspaceRoot }, privacyMode: "strict" },
      logger: createStderrLogger("silent"),
    });

    const instA = createServerInstance(depsA);
    const instB = createServerInstance(depsB);
    const [cA, sA] = InMemoryTransport.createLinkedPair();
    const [cB, sB] = InMemoryTransport.createLinkedPair();
    const clientA = new Client({ name: "iso-a", version: "0.1.0" });
    const clientB = new Client({ name: "iso-b", version: "0.1.0" });

    await instA.server.connect(sA);
    await clientA.connect(cA);
    await instB.server.connect(sB);
    await clientB.connect(cB);

    try {
      const listA = await clientA.callTool({ name: "list_reports", arguments: { limit: 10 } });
      const listB = await clientB.callTool({ name: "list_reports", arguments: { limit: 10 } });
      const idsA = (listA.structuredContent as { reports: { report_id: string }[] }).reports.map(
        (r) => r.report_id,
      );
      const idsB = (listB.structuredContent as { reports: { report_id: string }[] }).reports.map(
        (r) => r.report_id,
      );

      expect(idsA.every((id) => OPAQUE_REPORT_REF_PATTERN.test(id))).toBe(true);
      expect(idsB.every((id) => OPAQUE_REPORT_REF_PATTERN.test(id))).toBe(true);
      expect(idsA[0]).not.toBe(idsB[0]);

      // Token from Session A must fail safely on Session B.
      const foreign = await clientB.callTool({
        name: "get_report",
        arguments: { report_id: idsA[0]! },
      });
      expect(foreign.isError).toBe(true);
      expect(foreign.structuredContent).toMatchObject({ error: { code: "REPORT_NOT_FOUND" } });

      // Attempting to weaken privacy via tool argument is rejected.
      const weakenAttempt = await clientA.callTool({
        name: "get_report",
        arguments: { report_id: idsA[0]!, privacy_mode: "standard" },
      });
      expect(weakenAttempt.isError).toBe(true);

      // Verify SDK-generated validation errors do not disclose submitted secret field values.
      const secretVal = "SENTINEL_BAD_ARG_VALUE_888999";
      const badEnum = await clientA.callTool({
        name: "list_reports",
        arguments: { status: secretVal },
      });
      expect(badEnum.isError).toBe(true);
      expect(JSON.stringify(badEnum)).not.toContain(secretVal);

      const badType = await clientA.callTool({
        name: "list_reports",
        arguments: { limit: secretVal },
      });
      expect(badType.isError).toBe(true);
      expect(JSON.stringify(badType)).not.toContain(secretVal);
    } finally {
      await clientA.close();
      await instA.server.close();
      await clientB.close();
      await instB.server.close();
    }
  });

  it("holds ResourceGuard concurrency lease until handler settles, logs formatted error code, and recovers cleanly", async () => {
    const logs: string[] = [];
    const server = new McpServer(
      { name: "lease-test", version: "0.0.1" },
      { capabilities: { tools: {} } },
    );
    const registry = new ToolRegistry();
    const guard = new ResourceGuard({
      maxConcurrentRequests: 1,
      maxRequestsPerMinute: 20,
      requestTimeoutMs: 100,
    });
    const logger = createStderrLogger("warn", { write: (chunk) => logs.push(chunk) });
    const env = { deps: {}, logger, maxResponseBytes: 1024, resourceGuard: guard };

    let releaseHanging!: () => void;
    const hangGate = new Promise<void>((resolve) => {
      releaseHanging = resolve;
    });

    const slowTool = registerReadOnlyTool(server, registry, env, {
      name: "ignoring_timeout",
      title: "Ignoring Timeout",
      description: "Ignores AbortSignal until gate opens.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({ ok: z.boolean() }).strict(),
      handler: async () => {
        await hangGate;
        return { ok: true };
      },
    });

    const fastTool = registerReadOnlyTool(server, registry, env, {
      name: "fast_ok",
      title: "Fast Ok",
      description: "Returns quickly.",
      inputSchema: z.object({ big: z.boolean().optional() }).strict(),
      outputSchema: z.object({ ok: z.boolean(), pad: z.string().optional() }).strict(),
      handler: (input) => ({
        ok: true,
        ...(input.big ? { pad: "x".repeat(1200) } : {}),
      }),
    });

    const slowCb = slowTool.handler as unknown as (
      args: Record<string, never>,
      ctx: { mcpReq: { signal: AbortSignal } },
    ) => Promise<{ isError?: boolean; structuredContent?: unknown }>;
    const fastCb = fastTool.handler as unknown as (
      args: Record<string, unknown>,
      ctx: { mcpReq: { signal: AbortSignal } },
    ) => Promise<{ isError?: boolean; structuredContent?: unknown }>;

    const pendingSlow = slowCb({}, { mcpReq: { signal: new AbortController().signal } });
    // Phase 8 fix: REQUEST_TIMEOUT MUST return promptly even before hangGate opens!
    const timedOut = await pendingSlow;
    expect(timedOut.isError).toBe(true);
    expect(timedOut.structuredContent).toMatchObject({ error: { code: "REQUEST_TIMEOUT" } });

    // Lease MUST still be held while the underlying work continues unchecked.
    const blocked = await fastCb({}, { mcpReq: { signal: new AbortController().signal } });
    expect(blocked.isError).toBe(true);
    expect(blocked.structuredContent).toMatchObject({ error: { code: "RATE_LIMITED" } });

    // Once underlying work settles, the slot is released so subsequent valid calls recover cleanly.
    releaseHanging();
    await hangGate;
    await new Promise((r) => setTimeout(r, 10));

    // Subsequent valid call recovers cleanly.
    const recovered = await fastCb({}, { mcpReq: { signal: new AbortController().signal } });
    expect(recovered.isError).not.toBe(true);
    expect(recovered.structuredContent).toEqual({ ok: true });

    // Oversized response logs sanitized error code.
    const oversized = await fastCb(
      { big: true },
      { mcpReq: { signal: new AbortController().signal } },
    );
    expect(oversized.isError).toBe(true);
    expect(oversized.structuredContent).toMatchObject({ error: { code: "RESPONSE_TOO_LARGE" } });
    expect(logs.join("")).toContain("RESPONSE_TOO_LARGE");

    await server.close();
  });
});
