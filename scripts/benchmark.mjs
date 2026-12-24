import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os, { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { createServerInstance } from "../dist/server.js";
import { createAppDependencies } from "../dist/server/compose.js";
import { createStderrLogger } from "../dist/utils/logger.js";

function canonicalJSON(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : canonicalJSON(item))).join(",")}]`;
  }
  const entries = Object.entries(value)
    .filter(([, entryVal]) => entryVal !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJSON(v)}`).join(",")}}`;
}

function contentHash(value) {
  return createHash("sha256").update(canonicalJSON(value), "utf8").digest("hex");
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    p50Ms: Number(percentile(sorted, 50).toFixed(2)),
    p95Ms: Number(percentile(sorted, 95).toFixed(2)),
    maxMs: Number(sorted[sorted.length - 1].toFixed(2)),
  };
}

function generateWorkspace(wsRoot, count) {
  let targetReportId = "";
  let targetRevHash = "";
  const reportsDir = path.join(wsRoot, "reports");
  mkdirSync(reportsDir, { recursive: true });

  for (let i = 0; i < count; i += 1) {
    const id = `bench-case-${String(i).padStart(5, "0")}-0000-4000-8000-000000000000`;
    const rDir = path.join(reportsDir, id);
    const hasRev = i === 0;
    if (hasRev) {
      mkdirSync(path.join(rDir, "revisions"), { recursive: true });
    } else {
      mkdirSync(rDir, { recursive: true });
    }

    const doc = {
      schema_version: "1.0",
      id,
      created_at: `2026-11-${String((i % 28) + 1).padStart(2, "0")}T08:00:00.000Z`,
      updated_at: `2026-11-${String((i % 28) + 1).padStart(2, "0")}T10:00:00.000Z`,
      status: i % 5 === 0 ? "partial" : "complete",
      input: {
        schema_version: "1.0",
        subject: {
          name: `Synthetic Subject ${i}${i % 7 === 0 ? " Northwind" : ""}`,
          type: i % 3 === 0 ? "organization" : "person",
        },
      },
      findings: [
        {
          id: "1000000000000001",
          category: "professional",
          field: "employer",
          value: i % 7 === 0 ? "Northwind Robotics" : `Contoso Lab ${i}`,
          status: "verified",
          source_ids: ["2000000000000001"],
          confidence: { score: 0.85, explanation: "Synthetic public source." },
          identity: "anchored",
        },
        {
          id: "1000000000000002",
          category: "bio",
          field: "location",
          value: `City-${i % 20}`,
          status: "corroborated",
          source_ids: ["2000000000000001"],
          confidence: { score: 0.7, explanation: "Synthetic secondary note." },
          identity: "candidate",
        },
      ],
      sources: [
        {
          id: "2000000000000001",
          adapter: "github",
          url: `https://example.org/org/user-${i}`,
          retrieved_at: "2026-11-18T09:05:00.000Z",
          status: "ok",
        },
      ],
      evidence: [
        {
          id: "3000000000000001",
          finding_id: "1000000000000001",
          source_id: "2000000000000001",
          excerpt: `Synthetic excerpt for report ${i} mentioning ${i % 7 === 0 ? "Northwind Robotics" : "Contoso"}.`,
          retrieved_at: "2026-11-18T09:05:00.000Z",
        },
      ],
      connections: [],
      timeline: [],
      plan: [],
      warnings: [],
      summary: `Synthetic benchmark report #${i}.`,
      depth: "standard",
    };

    writeFileSync(path.join(rDir, "investigation.json"), JSON.stringify(doc), "utf8");
    if (hasRev) {
      const older = {
        ...doc,
        updated_at: "2026-11-01T07:00:00.000Z",
        findings: [{ ...doc.findings[0], value: "Northwind Prior" }, doc.findings[1]],
      };
      targetReportId = id;
      targetRevHash = contentHash(older);
      writeFileSync(
        path.join(rDir, "revisions", `${targetRevHash}.json`),
        canonicalJSON(older),
        "utf8",
      );
    }
  }

  return { targetReportId, targetRevHash };
}

async function benchmarkSize(count, mode) {
  const baseDir = mkdtempSync(path.join(tmpdir(), `phomber-mcp-bench-${count}-`));
  try {
    const wsRoot = path.join(baseDir, "ws");
    const genStart = performance.now();
    const { targetReportId, targetRevHash } = generateWorkspace(wsRoot, count);
    const genMs = performance.now() - genStart;

    const initStart = performance.now();
    const deps = createAppDependencies({
      configInput: {
        workspace: { workspaceRoot: wsRoot },
        privacyMode: mode,
        resourceLimits: {
          maxConcurrentRequests: 4,
          maxRequestsPerMinute: 600,
          requestTimeoutMs: 15_000,
        },
      },
      logger: createStderrLogger("silent"),
    });
    const instance = createServerInstance(deps);
    const [c, s] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "bench-client", version: "0.1.0" });
    await instance.server.connect(s);
    await client.connect(c);
    const initMs = performance.now() - initStart;

    const discStart = performance.now();
    await client.listTools();
    const discMs = performance.now() - discStart;

    const warmupRuns = 2;
    const sampleRuns = count >= 1000 ? 5 : 10;

    const measure = async (fn) => {
      for (let w = 0; w < warmupRuns; w += 1) {
        await fn();
      }
      const samples = [];
      let lastBytes = 0;
      for (let r = 0; r < sampleRuns; r += 1) {
        const t0 = performance.now();
        const res = await fn();
        samples.push(performance.now() - t0);
        lastBytes = Buffer.byteLength(JSON.stringify(res), "utf8");
      }
      return { ...summarize(samples), responseBytes: lastBytes };
    };

    try {
      const metrics = {
        list_reports: await measure(() =>
          client.callTool({ name: "list_reports", arguments: { limit: 20 } }),
        ),
        get_report: await measure(() =>
          client.callTool({ name: "get_report", arguments: { report_id: targetReportId } }),
        ),
        get_evidence: await measure(() =>
          client.callTool({ name: "get_evidence", arguments: { report_id: targetReportId } }),
        ),
        get_citations: await measure(() =>
          client.callTool({ name: "get_citations", arguments: { report_id: targetReportId } }),
        ),
        search_reports: await measure(() =>
          client.callTool({ name: "search_reports", arguments: { query: "Northwind", limit: 10 } }),
        ),
        compare_report_versions: await measure(() =>
          client.callTool({
            name: "compare_report_versions",
            arguments: {
              before: { report_id: targetReportId, revision_hash: targetRevHash },
              after: { report_id: targetReportId },
            },
          }),
        ),
      };

      const mem = process.memoryUsage();
      return {
        reports: count,
        privacyMode: mode,
        sampleRuns,
        warmupRuns,
        fixtureGenMs: Number(genMs.toFixed(1)),
        initMs: Number(initMs.toFixed(2)),
        toolDiscoveryMs: Number(discMs.toFixed(2)),
        rssMiB: Number((mem.rss / (1024 * 1024)).toFixed(1)),
        heapUsedMiB: Number((mem.heapUsed / (1024 * 1024)).toFixed(1)),
        metrics,
      };
    } finally {
      await client.close();
      await instance.server.close();
    }
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
}

async function main() {
  const mode = process.argv.includes("--strict") ? "strict" : "standard";
  const envInfo = {
    node: process.version,
    platform: `${process.platform} (${os.release()})`,
    arch: process.arch,
    cpus: os.cpus().length,
    cpuModel: os.cpus()[0]?.model ?? "unknown",
    totalMemGiB: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
    privacyMode: mode,
    listMaxReportsInspected: 200,
    searchMaxReportsInspected: 50,
  };
  const results = [];
  for (const size of [10, 100, 1000]) {
    results.push(await benchmarkSize(size, mode));
  }
  console.log(JSON.stringify({ environment: envInfo, results }, null, 2));
}

await main();
