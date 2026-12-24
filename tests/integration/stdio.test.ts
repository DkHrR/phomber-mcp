import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterEach, describe, expect, it } from "vitest";
import { CompareReportVersionsOutputSchema } from "../../src/domain/diff-service.js";
import { GetCitationsOutputSchema } from "../../src/domain/citations-service.js";
import { GetEvidenceOutputSchema } from "../../src/domain/evidence-service.js";
import { GetReportOutputSchema, ListReportsOutputSchema } from "../../src/domain/report-service.js";
import { SearchReportsOutputSchema } from "../../src/domain/search-service.js";
import { ServerInfoOutputSchema } from "../../src/tools/server-info.js";
import {
  DUMMY_API_KEY_IN_TEXT,
  DUMMY_CUSTOM_METADATA_TOKEN,
  DUMMY_EMAIL_IN_TEXT,
  DUMMY_PHONE_IN_TEXT,
  DUMMY_QUERY_SECRET,
  DUMMY_SECRET_CREDENTIAL,
  createPhase5WorkspaceFixture,
  type Phase5WorkspaceFixture,
} from "../fixtures/investigation-workspace-fixture.js";
import { buildWorkspaceManifest } from "../fixtures/workspace-fixture.js";

const serverEntry = resolve(import.meta.dirname, "../../dist/index.js");
const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
  name: string;
  version: string;
};

const EXPECTED_PRODUCTION_TOOLS = [
  "compare_report_versions",
  "get_citations",
  "get_evidence",
  "get_report",
  "list_reports",
  "search_reports",
  "server_info",
];

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

async function waitForExit(pid: number, timeoutMs = 5_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) {
      return true;
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
  }
  return !isProcessAlive(pid);
}

function assertTextMatchesStructured(result: {
  content: readonly { type: string; text?: string }[];
  structuredContent?: unknown;
}): void {
  const first = result.content[0];
  expect(first?.type).toBe("text");
  if (first?.type === "text" && typeof first.text === "string") {
    expect(JSON.parse(first.text)).toEqual(result.structuredContent);
  }
}

describe("STDIO MCP integration", () => {
  let client: Client | undefined;
  let transport: StdioClientTransport | undefined;
  let fixture: Phase5WorkspaceFixture | undefined;
  let stderrOutput = "";

  afterEach(async () => {
    const activePid = transport?.pid ?? null;
    try {
      await client?.close();
    } catch {
      // Ensure cleanup runs even if the test failed mid-flight.
    } finally {
      client = undefined;
      transport = undefined;
      if (activePid !== null && isProcessAlive(activePid)) {
        try {
          process.kill(activePid);
        } catch {
          // Process may have exited between check and kill.
        }
      }
      if (fixture !== undefined) {
        await fixture.cleanup();
        fixture = undefined;
      }
    }
  });

  it("discovers all seven read-only tools, executes the full end-to-end navigation workflow, preserves privacy, and exits cleanly", async () => {
    expect(existsSync(serverEntry)).toBe(true);
    fixture = await createPhase5WorkspaceFixture();
    const manifestBefore = await buildWorkspaceManifest(fixture.workspaceRoot);
    stderrOutput = "";

    transport = new StdioClientTransport({
      command: process.execPath,
      args: [serverEntry],
      env: {
        ...process.env,
        PHOMBER_HOME: fixture.workspaceRoot,
      },
      stderr: "pipe",
    });

    transport.stderr?.on("data", (chunk: Buffer | string) => {
      stderrOutput += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    });

    client = new Client({
      name: "phomber-mcp-stdio-test",
      version: "0.1.0",
    });

    await client.connect(transport);
    const serverPid = transport.pid;
    expect(serverPid).not.toBeNull();

    const serverVersion = client.getServerVersion();
    expect(serverVersion?.name).toBe(pkg.name);
    expect(serverVersion?.version).toBe(pkg.version);

    // 1. Discover exactly the 7 production tools (no test-only tools).
    const toolsList = await client.listTools();
    expect(toolsList.tools.map((t) => t.name).sort()).toEqual(EXPECTED_PRODUCTION_TOOLS);
    for (const tool of toolsList.tools) {
      expect(tool.annotations).toMatchObject({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
    }

    // 2. Invoke server_info.
    const infoRes = await client.callTool({ name: "server_info", arguments: {} });
    expect(infoRes.isError).not.toBe(true);
    const parsedInfo = ServerInfoOutputSchema.parse(infoRes.structuredContent);
    expect(parsedInfo).toEqual({
      name: pkg.name,
      version: pkg.version,
      transport: "stdio",
      readOnly: true,
      status: "ready",
    });
    assertTextMatchesStructured(infoRes);

    // 3. Discovery workflow driven strictly by IDs returned by preceding calls:
    // list_reports -> get_report -> get_evidence -> get_citations -> compare_report_versions
    const listRes = await client.callTool({
      name: "list_reports",
      arguments: { status: "complete", limit: 10 },
    });
    expect(listRes.isError).not.toBe(true);
    const listData = ListReportsOutputSchema.parse(listRes.structuredContent);
    assertTextMatchesStructured(listRes);
    expect(listData.reports).toHaveLength(1);
    const discoveredReportId = listData.reports[0]!.report_id;

    const reportRes = await client.callTool({
      name: "get_report",
      arguments: { report_id: discoveredReportId },
    });
    expect(reportRes.isError).not.toBe(true);
    const reportData = GetReportOutputSchema.parse(reportRes.structuredContent);
    assertTextMatchesStructured(reportRes);
    expect(reportData.available_revisions.hashes.length).toBeGreaterThanOrEqual(2);
    const discoveredFindingId = reportData.findings![0]!.id;
    const evidenceRes = await client.callTool({
      name: "get_evidence",
      arguments: { report_id: discoveredReportId, finding_id: discoveredFindingId },
    });
    expect(evidenceRes.isError).not.toBe(true);
    const evidenceData = GetEvidenceOutputSchema.parse(evidenceRes.structuredContent);
    assertTextMatchesStructured(evidenceRes);
    expect(evidenceData.items.length).toBeGreaterThanOrEqual(1);
    const discoveredEvidenceId = evidenceData.items[0]!.evidence_id;

    const citationsRes = await client.callTool({
      name: "get_citations",
      arguments: { report_id: discoveredReportId, evidence_id: discoveredEvidenceId },
    });
    expect(citationsRes.isError).not.toBe(true);
    const citationsData = GetCitationsOutputSchema.parse(citationsRes.structuredContent);
    assertTextMatchesStructured(citationsRes);
    expect(citationsData.citations.length).toBeGreaterThanOrEqual(1);

    // available_revisions.hashes lists validated filenames without reading contents;
    // iterate discovered hashes until a SHA-256-verified revision succeeds (recovering cleanly from INTEGRITY_MISMATCH).
    let compareRes: Awaited<ReturnType<Client["callTool"]>> | undefined;
    let sawIntegrityMismatch = false;
    for (const candidateHash of reportData.available_revisions.hashes) {
      const attempt = await client.callTool({
        name: "compare_report_versions",
        arguments: {
          before: { report_id: discoveredReportId, revision_hash: candidateHash },
          after: { report_id: discoveredReportId },
        },
      });
      if (attempt.isError === true) {
        expect(attempt.structuredContent).toMatchObject({
          error: { code: "INTEGRITY_MISMATCH" },
        });
        sawIntegrityMismatch = true;
        continue;
      }
      compareRes = attempt;
      break;
    }
    expect(sawIntegrityMismatch).toBe(true);
    expect(compareRes).toBeDefined();
    const compareData = CompareReportVersionsOutputSchema.parse(compareRes!.structuredContent);
    assertTextMatchesStructured(compareRes!);
    expect(compareData.report_id).toBe(discoveredReportId);

    // 4. Discovery via search_reports.
    const searchRes = await client.callTool({
      name: "search_reports",
      arguments: { query: "Northwind Robotics", limit: 10 },
    });
    expect(searchRes.isError).not.toBe(true);
    const searchData = SearchReportsOutputSchema.parse(searchRes.structuredContent);
    assertTextMatchesStructured(searchRes);
    expect(searchData.results.length).toBeGreaterThanOrEqual(1);

    // 5. Privacy guarantee across ALL tool responses combined.
    const combinedResponses = JSON.stringify([
      infoRes.structuredContent,
      listRes.structuredContent,
      reportRes.structuredContent,
      evidenceRes.structuredContent,
      citationsRes.structuredContent,
      compareRes!.structuredContent,
      searchRes.structuredContent,
    ]);
    for (const secret of [
      DUMMY_SECRET_CREDENTIAL,
      DUMMY_API_KEY_IN_TEXT,
      DUMMY_EMAIL_IN_TEXT,
      DUMMY_PHONE_IN_TEXT,
      DUMMY_QUERY_SECRET,
      DUMMY_CUSTOM_METADATA_TOKEN,
      "data:image/png;base64",
      "javascript:alert",
      fixture.workspaceRoot,
    ]) {
      expect(combinedResponses).not.toContain(secret);
    }

    // 6. Malformed input and unknown tool rejection.
    const badInputRes = await client.callTool({
      name: "server_info",
      arguments: { unexpected: "value" },
    });
    expect(badInputRes.isError).toBe(true);
    let unknownToolRejected = false;
    try {
      const unknownRes = await client.callTool({ name: "nonexistent_tool", arguments: {} });
      unknownToolRejected = unknownRes.isError === true;
    } catch {
      unknownToolRejected = true;
    }
    expect(unknownToolRejected).toBe(true);

    // 7. Close cleanly and confirm no orphan process, empty stderr, and intact workspace.
    await client.close();
    client = undefined;

    if (serverPid !== null) {
      expect(await waitForExit(serverPid)).toBe(true);
    }
    expect(stderrOutput).toBe("");

    const manifestAfter = await buildWorkspaceManifest(fixture.workspaceRoot);
    expect(manifestAfter).toEqual(manifestBefore);
  });

  it("enforces strict privacy mode over STDIO across the full seven-tool workflow using opaque report references", async () => {
    expect(existsSync(serverEntry)).toBe(true);
    fixture = await createPhase5WorkspaceFixture();
    const manifestBefore = await buildWorkspaceManifest(fixture.workspaceRoot);
    stderrOutput = "";

    transport = new StdioClientTransport({
      command: process.execPath,
      args: [serverEntry],
      env: {
        ...process.env,
        PHOMBER_HOME: fixture.workspaceRoot,
        PHOMBER_MCP_PRIVACY_MODE: "strict",
      },
      stderr: "pipe",
    });

    transport.stderr?.on("data", (chunk: Buffer | string) => {
      stderrOutput += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    });

    client = new Client({
      name: "phomber-mcp-stdio-strict-test",
      version: "0.1.0",
    });

    await client.connect(transport);
    const serverPid = transport.pid;

    const toolsList = await client.listTools();
    expect(toolsList.tools.map((t) => t.name).sort()).toEqual(EXPECTED_PRODUCTION_TOOLS);

    const listRes = await client.callTool({
      name: "list_reports",
      arguments: { status: "complete", limit: 10 },
    });
    expect(listRes.isError).not.toBe(true);
    const listData = ListReportsOutputSchema.parse(listRes.structuredContent);
    assertTextMatchesStructured(listRes);
    expect(listData.privacy_mode).toBe("strict");
    expect(listData.reports).toHaveLength(1);
    const opaqueReportId = listData.reports[0]!.report_id;
    expect(opaqueReportId).toMatch(/^rpt_[a-f0-9]{16}$/);
    expect(listData.reports[0]!.name).toMatch(/^Subject \[[a-f0-9]{8}\]$/);

    const reportRes = await client.callTool({
      name: "get_report",
      arguments: { report_id: opaqueReportId },
    });
    expect(reportRes.isError).not.toBe(true);
    const reportData = GetReportOutputSchema.parse(reportRes.structuredContent);
    assertTextMatchesStructured(reportRes);
    expect(reportData.privacy_mode).toBe("strict");
    expect(reportData.report_id).toBe(opaqueReportId);
    expect(reportData.overview?.summary).toBe("[omitted in strict mode]");

    const evidenceRes = await client.callTool({
      name: "get_evidence",
      arguments: { report_id: opaqueReportId, finding_id: reportData.findings![0]!.id },
    });
    expect(evidenceRes.isError).not.toBe(true);
    const evidenceData = GetEvidenceOutputSchema.parse(evidenceRes.structuredContent);
    assertTextMatchesStructured(evidenceRes);
    expect(evidenceData.privacy_mode).toBe("strict");
    expect(evidenceData.items[0]?.excerpt).toBe("[restricted in strict mode]");

    const citationsRes = await client.callTool({
      name: "get_citations",
      arguments: { report_id: opaqueReportId, evidence_id: evidenceData.items[0]!.evidence_id },
    });
    expect(citationsRes.isError).not.toBe(true);
    const citationsData = GetCitationsOutputSchema.parse(citationsRes.structuredContent);
    assertTextMatchesStructured(citationsRes);
    expect(citationsData.privacy_mode).toBe("strict");
    expect(
      citationsData.citations.every((c) => c.claim_preview === "[restricted in strict mode]"),
    ).toBe(true);

    let compareRes: Awaited<ReturnType<Client["callTool"]>> | undefined;
    for (const candidateHash of reportData.available_revisions.hashes) {
      const attempt = await client.callTool({
        name: "compare_report_versions",
        arguments: {
          before: { report_id: opaqueReportId, revision_hash: candidateHash },
          after: { report_id: opaqueReportId },
        },
      });
      if (attempt.isError === true) {
        continue;
      }
      compareRes = attempt;
      break;
    }
    expect(compareRes).toBeDefined();
    const compareData = CompareReportVersionsOutputSchema.parse(compareRes!.structuredContent);
    assertTextMatchesStructured(compareRes!);
    expect(compareData.privacy_mode).toBe("strict");
    expect(compareData.report_id).toBe(opaqueReportId);

    const searchRes = await client.callTool({
      name: "search_reports",
      arguments: { query: "Northwind Robotics", limit: 10 },
    });
    expect(searchRes.isError).not.toBe(true);
    const searchData = SearchReportsOutputSchema.parse(searchRes.structuredContent);
    assertTextMatchesStructured(searchRes);
    expect(searchData.privacy_mode).toBe("strict");
    expect(searchData.query_terms).toEqual([]);
    expect(searchData.results.every((r) => r.snippets.length === 0)).toBe(true);

    const combined = JSON.stringify([
      listRes.structuredContent,
      reportRes.structuredContent,
      evidenceRes.structuredContent,
      citationsRes.structuredContent,
      compareRes!.structuredContent,
      searchRes.structuredContent,
    ]);
    for (const forbidden of [
      DUMMY_SECRET_CREDENTIAL,
      DUMMY_API_KEY_IN_TEXT,
      DUMMY_EMAIL_IN_TEXT,
      DUMMY_PHONE_IN_TEXT,
      DUMMY_QUERY_SECRET,
      DUMMY_CUSTOM_METADATA_TOKEN,
      "data:image/png;base64",
      "javascript:alert",
      fixture.workspaceRoot,
      "avery-case-",
      "Northwind",
    ]) {
      expect(combined).not.toContain(forbidden);
    }

    await client.close();
    client = undefined;
    if (serverPid !== null) {
      expect(await waitForExit(serverPid)).toBe(true);
    }
    expect(stderrOutput).toBe("");
    expect(await buildWorkspaceManifest(fixture.workspaceRoot)).toEqual(manifestBefore);
  });

  it("still serves server_info over STDIO when PHOMBER_HOME does not exist", async () => {
    transport = new StdioClientTransport({
      command: process.execPath,
      args: [serverEntry],
      env: {
        ...process.env,
        PHOMBER_HOME: resolve(import.meta.dirname, "../__nonexistent_phomber_workspace__"),
      },
      stderr: "pipe",
    });

    transport.stderr?.on("data", (chunk: Buffer | string) => {
      stderrOutput += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    });

    client = new Client({ name: "phomber-mcp-missing-ws-test", version: "0.1.0" });
    await client.connect(transport);
    const infoRes = await client.callTool({ name: "server_info", arguments: {} });
    expect(infoRes.isError).not.toBe(true);
    expect(ServerInfoOutputSchema.parse(infoRes.structuredContent).status).toBe("ready");
    await client.close();
    client = undefined;
    expect(stderrOutput).toBe("");
  });
});
