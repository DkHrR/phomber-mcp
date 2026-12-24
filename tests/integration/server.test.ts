import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod/v4";
import { resolveServerConfig } from "../../src/config/server.js";
import { canonicalJSON, contentHash } from "../../src/domain/integrity.js";
import { createServer, createServerInstance, type ToolRegistrar } from "../../src/server.js";
import { createAppDependencies } from "../../src/server/compose.js";
import { registerReadOnlyTool } from "../../src/server/register-tool.js";
import { ServerInfoOutputSchema } from "../../src/tools/server-info.js";
import { createStderrLogger } from "../../src/utils/logger.js";
import {
  CASE_A_ID,
  createPhase5WorkspaceFixture,
} from "../fixtures/investigation-workspace-fixture.js";
import { VALID_REPORT_ID, makeMinimalInvestigation } from "../fixtures/domain-fixtures.js";
import { buildWorkspaceManifest } from "../fixtures/workspace-fixture.js";

const TEST_ONLY_TOOL_NAME = "test_only_report_summary";

const TestSummaryInputSchema = z
  .object({
    reportId: z.string().min(1),
    revisionHash: z.string().min(1).optional(),
    simulateOversize: z.boolean().optional(),
  })
  .strict();

const TestSummaryOutputSchema = z
  .object({
    reportId: z.string(),
    status: z.string(),
    contentHash: z.string().length(64),
    findingCount: z.number().int().min(0),
    padding: z.string().optional(),
  })
  .strict();

/**
 * TEST-ONLY read-only tool exercising the complete pipeline:
 * MCP client -> registerReadOnlyTool -> PhomberDataAdapter -> PhomberWorkspaceReader
 * -> synthetic workspace -> allowlisted summary response.
 * Never registered in production `src/server.ts` or `src/index.ts`.
 */
const registerTestOnlySummaryTool: ToolRegistrar = (server, registry, env) => {
  registerReadOnlyTool(server, registry, env, {
    name: TEST_ONLY_TOOL_NAME,
    title: "Test-Only Report Summary",
    description: "Test fixture tool verifying the validated adapter pipeline.",
    inputSchema: TestSummaryInputSchema,
    outputSchema: TestSummaryOutputSchema,
    handler: async (input, context) => {
      if (input.revisionHash !== undefined) {
        const rev = await context.deps.adapter.getRevision(input.reportId, input.revisionHash);
        return {
          reportId: rev.reportId,
          status: rev.document.status,
          contentHash: rev.revisionHash,
          findingCount: rev.document.findings.length,
        };
      }
      const inv = await context.deps.adapter.getInvestigation(input.reportId);
      return {
        reportId: inv.reportId,
        status: inv.document.status,
        contentHash: inv.contentHash,
        findingCount: inv.document.findings.length,
        ...(input.simulateOversize === true ? { padding: "x".repeat(1200) } : {}),
      };
    },
  });
};

describe("MCP server factory & in-process integration", () => {
  let baseDir: string;
  let workspaceRoot: string;
  let validRevisionHash: string;
  let corruptedRevisionHash: string;

  beforeEach(async () => {
    baseDir = await mkdtemp(path.join(tmpdir(), "phomber-mcp-server-"));
    workspaceRoot = path.join(baseDir, "ws");

    const reportDir = path.join(workspaceRoot, "reports", VALID_REPORT_ID);
    await mkdir(path.join(reportDir, "revisions"), { recursive: true });

    const doc = makeMinimalInvestigation(VALID_REPORT_ID);
    await writeFile(path.join(reportDir, "investigation.json"), JSON.stringify(doc), "utf8");

    validRevisionHash = contentHash(doc);
    await writeFile(
      path.join(reportDir, "revisions", `${validRevisionHash}.json`),
      canonicalJSON(doc),
      "utf8",
    );

    corruptedRevisionHash = "f".repeat(64);
    await writeFile(
      path.join(reportDir, "revisions", `${corruptedRevisionHash}.json`),
      JSON.stringify({ ...doc, summary: "tampered" }),
      "utf8",
    );
  });

  afterEach(async () => {
    await rm(baseDir, { recursive: true, force: true });
  });

  it("exposes exactly the seven production tools in createServer() and works when workspace is missing", async () => {
    const missingWorkspace = path.join(baseDir, "does-not-exist");
    const deps = createAppDependencies({
      configInput: { workspace: { workspaceRoot: missingWorkspace } },
      logger: createStderrLogger("silent"),
    });
    const server = createServer({ dependencies: deps });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "inproc-test", version: "0.1.0" });

    await server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const list = await client.listTools();
      expect(list.tools.map((t) => t.name).sort()).toEqual([
        "compare_report_versions",
        "get_citations",
        "get_evidence",
        "get_report",
        "list_reports",
        "search_reports",
        "server_info",
      ]);

      const result = await client.callTool({ name: "server_info", arguments: {} });
      expect(result.isError).not.toBe(true);
      expect(ServerInfoOutputSchema.parse(result.structuredContent)).toEqual({
        name: deps.metadata.name,
        version: deps.metadata.version,
        transport: "stdio",
        readOnly: true,
        status: "ready",
      });
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("supports multiple isolated server instances with distinct injected dependencies", async () => {
    const depsA = createAppDependencies({
      configInput: { workspace: { workspaceRoot: path.join(baseDir, "a") } },
      metadata: { name: "server-a", version: "1.0.0" },
      logger: createStderrLogger("silent"),
    });
    const depsB = createAppDependencies({
      configInput: { workspace: { workspaceRoot: path.join(baseDir, "b") } },
      metadata: { name: "server-b", version: "2.0.0" },
      logger: createStderrLogger("silent"),
    });

    const instanceA = createServerInstance(depsA);
    const instanceB = createServerInstance(depsB);

    const [cA, sA] = InMemoryTransport.createLinkedPair();
    const [cB, sB] = InMemoryTransport.createLinkedPair();
    const clientA = new Client({ name: "client-a", version: "0.1.0" });
    const clientB = new Client({ name: "client-b", version: "0.1.0" });

    await instanceA.server.connect(sA);
    await clientA.connect(cA);
    await instanceB.server.connect(sB);
    await clientB.connect(cB);

    try {
      const resA = await clientA.callTool({ name: "server_info", arguments: {} });
      const resB = await clientB.callTool({ name: "server_info", arguments: {} });
      expect(resA.structuredContent).toMatchObject({ name: "server-a", version: "1.0.0" });
      expect(resB.structuredContent).toMatchObject({ name: "server-b", version: "2.0.0" });
    } finally {
      await clientA.close();
      await instanceA.server.close();
      await clientB.close();
      await instanceB.server.close();
    }
  });

  it("executes the complete validated read-only pipeline through a test-only tool without modifying disk", async () => {
    const before = await buildWorkspaceManifest(workspaceRoot);
    const logs: string[] = [];
    const deps = createAppDependencies({
      configInput: { workspace: { workspaceRoot }, maxResponseBytes: 1024 },
      logger: createStderrLogger("warn", { write: (chunk) => logs.push(chunk) }),
    });

    const instance = createServerInstance(deps, [registerTestOnlySummaryTool]);
    expect(instance.registry.list()).toEqual([
      "server_info",
      "list_reports",
      "get_report",
      "get_evidence",
      "get_citations",
      "search_reports",
      "compare_report_versions",
      TEST_ONLY_TOOL_NAME,
    ]);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "pipeline-client", version: "0.1.0" });
    await instance.server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const invRes = await client.callTool({
        name: TEST_ONLY_TOOL_NAME,
        arguments: { reportId: VALID_REPORT_ID },
      });
      expect(invRes.isError).not.toBe(true);
      expect(TestSummaryOutputSchema.parse(invRes.structuredContent)).toEqual({
        reportId: VALID_REPORT_ID,
        status: "complete",
        contentHash: validRevisionHash,
        findingCount: 0,
      });

      const revRes = await client.callTool({
        name: TEST_ONLY_TOOL_NAME,
        arguments: { reportId: VALID_REPORT_ID, revisionHash: validRevisionHash },
      });
      expect(revRes.isError).not.toBe(true);
      expect(revRes.structuredContent).toMatchObject({
        reportId: VALID_REPORT_ID,
        contentHash: validRevisionHash,
      });

      // Missing report
      const missingRes = await client.callTool({
        name: TEST_ONLY_TOOL_NAME,
        arguments: { reportId: "missing-report-0000000000000000" },
      });
      expect(missingRes.isError).toBe(true);
      expect(missingRes.structuredContent).toMatchObject({
        error: { code: "REPORT_NOT_FOUND" },
      });

      // Path traversal attempt
      const traversalRes = await client.callTool({
        name: TEST_ONLY_TOOL_NAME,
        arguments: { reportId: "../credentials.json" },
      });
      expect(traversalRes.isError).toBe(true);
      expect(traversalRes.structuredContent).toMatchObject({
        error: { code: "PATH_NOT_ALLOWED" },
      });

      // Corrupted revision integrity mismatch
      const integrityRes = await client.callTool({
        name: TEST_ONLY_TOOL_NAME,
        arguments: { reportId: VALID_REPORT_ID, revisionHash: corruptedRevisionHash },
      });
      expect(integrityRes.isError).toBe(true);
      expect(integrityRes.structuredContent).toMatchObject({
        error: { code: "INTEGRITY_MISMATCH" },
      });

      // Oversized response returns a compact sanitized error without truncating JSON
      const oversizeRes = await client.callTool({
        name: TEST_ONLY_TOOL_NAME,
        arguments: { reportId: VALID_REPORT_ID, simulateOversize: true },
      });
      expect(oversizeRes.isError).toBe(true);
      expect(oversizeRes.structuredContent).toMatchObject({
        error: { code: "RESPONSE_TOO_LARGE" },
      });

      // Logs must contain error codes only — never report IDs or paths.
      const combinedLogs = logs.join("");
      expect(combinedLogs).toContain("REPORT_NOT_FOUND");
      expect(combinedLogs).toContain("PATH_NOT_ALLOWED");
      expect(combinedLogs).toContain("INTEGRITY_MISMATCH");
      expect(combinedLogs).not.toContain(VALID_REPORT_ID);
      expect(combinedLogs).not.toContain(workspaceRoot);
    } finally {
      await client.close();
      await instance.server.close();
    }

    // Default composition performs zero workspace reads even without options.
    const defaultDeps = createAppDependencies();
    expect(defaultDeps.config.maxResponseBytes).toBe(64 * 1024);

    // Explicit config + responsePolicy hook flows through compose -> server -> tool response.
    const policyConfig = resolveServerConfig(
      { workspace: { workspaceRoot } },
      { env: {}, platform: process.platform },
    );
    const policyDeps = createAppDependencies({
      config: policyConfig,
      responsePolicy: {
        transform: (value) => {
          const record = value as Record<string, unknown>;
          return { ...record, status: "policy-transformed" };
        },
      },
    });
    const policyInstance = createServerInstance(policyDeps, [registerTestOnlySummaryTool]);
    const [pc, ps] = InMemoryTransport.createLinkedPair();
    const policyClient = new Client({ name: "policy-client", version: "0.1.0" });
    await policyInstance.server.connect(ps);
    await policyClient.connect(pc);
    try {
      const res = await policyClient.callTool({
        name: TEST_ONLY_TOOL_NAME,
        arguments: { reportId: VALID_REPORT_ID },
      });
      expect(res.isError).not.toBe(true);
      expect(res.structuredContent).toMatchObject({ status: "policy-transformed" });
    } finally {
      await policyClient.close();
      await policyInstance.server.close();
    }

    const after = await buildWorkspaceManifest(workspaceRoot);
    expect(after).toEqual(before);
  });

  it("supports repeated initialization and clean disposal without leaking state", async () => {
    for (let i = 0; i < 3; i += 1) {
      const deps = createAppDependencies({
        configInput: { workspace: { workspaceRoot: path.join(baseDir, `missing-${i}`) } },
        logger: createStderrLogger("silent"),
      });
      const instance = createServerInstance(deps);
      const [c, s] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: `repeat-${i}`, version: "0.1.0" });
      await instance.server.connect(s);
      await client.connect(c);
      const res = await client.callTool({ name: "server_info", arguments: {} });
      expect(res.isError).not.toBe(true);
      await client.close();
      await instance.server.close();
    }
  });

  it("invokes all six production investigation tools in-process via InMemoryTransport", async () => {
    const p5 = await createPhase5WorkspaceFixture();
    const deps = createAppDependencies({
      configInput: { workspace: { workspaceRoot: p5.workspaceRoot } },
      logger: createStderrLogger("silent"),
    });
    const instance = createServerInstance(deps);
    const [c, s] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "all-tools-inproc", version: "0.1.0" });

    await instance.server.connect(s);
    await client.connect(c);
    try {
      const listRes = await client.callTool({ name: "list_reports", arguments: {} });
      expect(listRes.isError).not.toBe(true);

      const repRes = await client.callTool({
        name: "get_report",
        arguments: { report_id: CASE_A_ID },
      });
      expect(repRes.isError).not.toBe(true);

      const evRes = await client.callTool({
        name: "get_evidence",
        arguments: { report_id: CASE_A_ID },
      });
      expect(evRes.isError).not.toBe(true);

      const citRes = await client.callTool({
        name: "get_citations",
        arguments: { report_id: CASE_A_ID },
      });
      expect(citRes.isError).not.toBe(true);

      const searchRes = await client.callTool({
        name: "search_reports",
        arguments: { query: "Northwind" },
      });
      expect(searchRes.isError).not.toBe(true);

      const diffRes = await client.callTool({
        name: "compare_report_versions",
        arguments: {
          before: { report_id: CASE_A_ID, revision_hash: p5.revision1Hash },
          after: { report_id: CASE_A_ID },
        },
      });
      expect(diffRes.isError).not.toBe(true);
    } finally {
      await client.close();
      await instance.server.close();
      await p5.cleanup();
    }
  });
});
