import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
const bundledNpmCli = path.join(
  path.dirname(process.execPath),
  "node_modules",
  "npm",
  "bin",
  "npm-cli.js",
);
function runNpm(args, options = {}) {
  if (typeof process.env.npm_execpath === "string" && process.env.npm_execpath.length > 0) {
    return execFileSync(process.execPath, [process.env.npm_execpath, ...args], options);
  }
  if (existsSync(bundledNpmCli)) {
    return execFileSync(process.execPath, [bundledNpmCli, ...args], options);
  }
  return execFileSync(npmCmd, args, { ...options, shell: process.platform === "win32" });
}

const DUMMY_EMAIL = "smoke.sentinel@example.invalid";
const DUMMY_KEY = "sk_live_SMOKE_SENTINEL_12345678";
const REPORT_ID = "smoke-test-case-00000000-0000-4000-8000-000000000001";

const EXPECTED_TOOLS = [
  "compare_report_versions",
  "get_citations",
  "get_evidence",
  "get_report",
  "list_reports",
  "search_reports",
  "server_info",
];

function parseArgTarball(argv) {
  const idx = argv.indexOf("--tarball");
  if (idx !== -1 && typeof argv[idx + 1] === "string") {
    return path.resolve(argv[idx + 1]);
  }
  return undefined;
}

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

function createSyntheticSmokeWorkspace(wsRoot) {
  const reportDir = path.join(wsRoot, "reports", REPORT_ID);
  mkdirSync(path.join(reportDir, "revisions"), { recursive: true });

  const doc = {
    schema_version: "1.0",
    id: REPORT_ID,
    created_at: "2026-11-18T09:00:00.000Z",
    updated_at: "2026-11-18T10:00:00.000Z",
    status: "complete",
    input: { schema_version: "1.0", subject: { name: "Smoke Subject", type: "person" } },
    findings: [
      {
        id: "1000000000000001",
        category: "bio",
        field: "note",
        value: `Northwind Smoke ${DUMMY_EMAIL} ${DUMMY_KEY}`,
        status: "verified",
        source_ids: ["2000000000000001"],
        confidence: { score: 0.9, explanation: "Observed." },
        identity: "anchored",
      },
    ],
    sources: [
      {
        id: "2000000000000001",
        adapter: "github",
        url: "https://example.org/smoke/profile",
        retrieved_at: "2026-11-18T09:05:00.000Z",
        status: "ok",
      },
    ],
    evidence: [
      {
        id: "3000000000000001",
        finding_id: "1000000000000001",
        source_id: "2000000000000001",
        excerpt: `Northwind smoke excerpt ${DUMMY_EMAIL}`,
        retrieved_at: "2026-11-18T09:05:00.000Z",
      },
    ],
    connections: [],
    timeline: [],
    plan: [],
    warnings: [],
    summary: "Synthetic smoke test investigation.",
    depth: "standard",
  };

  const older = {
    ...doc,
    updated_at: "2026-11-18T09:30:00.000Z",
    findings: [{ ...doc.findings[0], value: "Prior Smoke Value" }],
  };
  const revHash = contentHash(older);

  writeFileSync(path.join(reportDir, "investigation.json"), JSON.stringify(doc), "utf8");
  writeFileSync(path.join(reportDir, "revisions", `${revHash}.json`), canonicalJSON(older), "utf8");
  return { revHash };
}

class StdioJsonRpcClient {
  constructor(command, args, env) {
    this.nextId = 1;
    this.pending = new Map();
    this.stdoutBuf = "";
    this.stderrBuf = "";
    this.child = spawn(command, args, { env, stdio: ["pipe", "pipe", "pipe"] });

    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk) => {
      this.stdoutBuf += chunk;
      let newlineIdx = this.stdoutBuf.indexOf("\n");
      while (newlineIdx !== -1) {
        const line = this.stdoutBuf.slice(0, newlineIdx).trim();
        this.stdoutBuf = this.stdoutBuf.slice(newlineIdx + 1);
        if (line.length > 0) {
          const msg = JSON.parse(line);
          if (typeof msg.id === "number" && this.pending.has(msg.id)) {
            const { resolve, reject } = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            if (msg.error) {
              reject(new Error(`RPC error: ${JSON.stringify(msg.error)}`));
            } else {
              resolve(msg.result);
            }
          }
        }
        newlineIdx = this.stdoutBuf.indexOf("\n");
      }
    });

    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk) => {
      this.stderrBuf += chunk;
    });
  }

  request(method, params = {}) {
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for ${method}`));
      }, 10_000);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.child.stdin.write(`${payload}\n`);
    });
  }

  notify(method, params = {}) {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  async close() {
    this.child.stdin.end();
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try {
          this.child.kill();
        } catch {
          // Process already exited.
        }
        resolve();
      }, 5_000);
      this.child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(`Smoke assertion failed: ${message}`);
  }
}

async function runModeCheck(installedEntry, wsRoot, revHash, mode) {
  const client = new StdioJsonRpcClient(process.execPath, [installedEntry], {
    ...process.env,
    PHOMBER_HOME: wsRoot,
    PHOMBER_MCP_PRIVACY_MODE: mode,
  });

  try {
    const init = await client.request("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "phomber-smoke-client", version: "1.0.0" },
    });
    assert(
      init.serverInfo?.name === "phomber-mcp",
      `unexpected server name: ${init.serverInfo?.name}`,
    );
    client.notify("notifications/initialized", {});

    const toolsRes = await client.request("tools/list", {});
    const toolNames = toolsRes.tools.map((t) => t.name).sort();
    assert(
      JSON.stringify(toolNames) === JSON.stringify(EXPECTED_TOOLS),
      `unexpected tools in ${mode}: ${toolNames.join(",")}`,
    );

    const callTool = async (name, args = {}) => {
      const res = await client.request("tools/call", { name, arguments: args });
      assert(
        res.isError !== true,
        `tool ${name} returned error in ${mode}: ${JSON.stringify(res)}`,
      );
      return res;
    };

    const info = await callTool("server_info", {});
    assert(info.structuredContent?.status === "ready", "server_info not ready");

    const list = await callTool("list_reports", { limit: 10 });
    assert(list.structuredContent?.privacy_mode === mode, "list_reports privacy_mode mismatch");
    const discoveredId = list.structuredContent.reports[0].report_id;
    if (mode === "strict") {
      assert(/^rpt_[a-f0-9]{16}$/.test(discoveredId), "strict mode did not emit opaque report_id");
    }

    const report = await callTool("get_report", { report_id: discoveredId });
    const findingId = report.structuredContent.findings[0].id;
    const evidence = await callTool("get_evidence", {
      report_id: discoveredId,
      finding_id: findingId,
    });
    const evidenceId = evidence.structuredContent.items[0].evidence_id;
    const citations = await callTool("get_citations", {
      report_id: discoveredId,
      evidence_id: evidenceId,
    });
    const search = await callTool("search_reports", { query: "Northwind", limit: 10 });
    const diff = await callTool("compare_report_versions", {
      before: { report_id: discoveredId, revision_hash: revHash },
      after: { report_id: discoveredId },
    });

    const combined = JSON.stringify([info, list, report, evidence, citations, search, diff]);
    assert(!combined.includes(DUMMY_EMAIL), `email leaked in ${mode}`);
    assert(!combined.includes(DUMMY_KEY), `api key leaked in ${mode}`);
    assert(!combined.includes(wsRoot), `workspace path leaked in ${mode}`);
    if (mode === "strict") {
      assert(search.structuredContent.query_terms.length === 0, "strict search echoed query_terms");
      assert(
        search.structuredContent.results[0].snippets.length === 0,
        "strict search leaked snippets",
      );
    }
  } finally {
    await client.close();
  }

  assert(client.stderrBuf === "", `unexpected stderr in ${mode}: ${client.stderrBuf}`);
}

function checkPackagedDocs(root) {
  const broken = [];
  for (const folder of [root, path.join(root, "docs")]) {
    for (const name of readdirSync(folder).filter((entry) => entry.endsWith(".md"))) {
      const markdown = readFileSync(path.join(folder, name), "utf8");
      for (const match of markdown.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
        const target = match[1];
        if (/^https?:\/\//.test(target)) continue;
        const resolved = path.resolve(folder, target);
        const relative = path.relative(root, resolved);
        if (
          relative === ".." ||
          relative.startsWith(`..${path.sep}`) ||
          path.isAbsolute(relative) ||
          !existsSync(resolved)
        ) {
          broken.push(`${name} -> ${target}`);
        }
      }
    }
  }
  assert(broken.length === 0, `broken Markdown links in installed package: ${broken.join(", ")}`);
}

async function main() {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "phomber-mcp-smoke-"));
  try {
    const packDir = path.join(tempRoot, "pack");
    const consumerDir = path.join(tempRoot, "consumer");
    const wsRoot = path.join(tempRoot, "ws");
    mkdirSync(packDir, { recursive: true });
    mkdirSync(consumerDir, { recursive: true });

    let tarballPath = parseArgTarball(process.argv.slice(2));
    if (!tarballPath) {
      const packOutput = runNpm(["pack", "--pack-destination", packDir, "--json"], {
        cwd: repoRoot,
        encoding: "utf8",
      });
      const packInfo = JSON.parse(packOutput)[0];
      tarballPath = path.join(packDir, packInfo.filename);

      const allowedExact = new Set([
        "LICENSE",
        "THIRD_PARTY_NOTICES.md",
        "README.md",
        "SECURITY.md",
        "CONTRIBUTING.md",
        "CHANGELOG.md",
        "package.json",
      ]);
      const badFiles = packInfo.files.filter(
        (f) =>
          !(allowedExact.has(f.path) || f.path.startsWith("dist/") || f.path.startsWith("docs/")),
      );
      assert(badFiles.length === 0, `unexpected files in tarball: ${JSON.stringify(badFiles)}`);
      const mapOrDts = packInfo.files.filter(
        (f) => f.path.endsWith(".d.ts") || f.path.endsWith(".map"),
      );
      assert(
        mapOrDts.length === 0,
        `CLI tarball should not ship .d.ts/.map files: ${mapOrDts.length}`,
      );
      console.log(
        `Tarball verified: ${packInfo.filename} (${packInfo.size} B packed, ${packInfo.unpackedSize} B unpacked, ${packInfo.entryCount} entries)`,
      );
    }

    writeFileSync(
      path.join(consumerDir, "package.json"),
      JSON.stringify({ name: "smoke-consumer", private: true, type: "module" }),
      "utf8",
    );
    runNpm(["install", "--omit=dev", "--no-audit", "--no-fund", tarballPath], {
      cwd: consumerDir,
      stdio: "inherit",
    });

    const forbiddenDevPkgs = [
      "tsx",
      "vitest",
      "eslint",
      "typescript",
      "@modelcontextprotocol/client",
    ];
    for (const pkgName of forbiddenDevPkgs) {
      assert(
        !existsSync(path.join(consumerDir, "node_modules", pkgName)),
        `dev package leaked into production install: ${pkgName}`,
      );
    }

    const installedPkgRoot = path.join(consumerDir, "node_modules", "phomber-mcp");
    const installedPkg = JSON.parse(
      readFileSync(path.join(installedPkgRoot, "package.json"), "utf8"),
    );
    assert(installedPkg.bin?.["phomber-mcp"] === "dist/index.js", "missing expected bin entry");

    // Verify required license and upstream notices are packaged.
    for (const requiredFile of ["LICENSE", "THIRD_PARTY_NOTICES.md", "README.md"]) {
      assert(
        existsSync(path.join(installedPkgRoot, requiredFile)),
        `missing required packaged file: ${requiredFile}`,
      );
    }
    const noticesContent = readFileSync(
      path.join(installedPkgRoot, "THIRD_PARTY_NOTICES.md"),
      "utf8",
    );
    assert(
      noticesContent.includes("Copyright (c) 2026 s41r4j"),
      "THIRD_PARTY_NOTICES.md missing upstream copyright notice",
    );

    // Check local file links in all shipped Markdown, including the guides.
    checkPackagedDocs(installedPkgRoot);

    // Confirm no private or dev-only directories leaked into the installed package.
    for (const forbiddenDir of [".demo", ".agents", "tests", "scripts", ".git"]) {
      assert(
        !existsSync(path.join(installedPkgRoot, forbiddenDir)),
        `forbidden directory leaked into package: ${forbiddenDir}`,
      );
    }

    const installedEntry = path.join(installedPkgRoot, installedPkg.bin["phomber-mcp"]);
    assert(existsSync(installedEntry), "installed bin target missing");

    // Ensure compiled dist/index.js contains no embedded repo absolute path.
    const distContent = readFileSync(installedEntry, "utf8");
    assert(!distContent.includes(repoRoot), "compiled entrypoint contains absolute repo path");
    assert(distContent.startsWith("#!/usr/bin/env node"), "missing Node shebang");

    const { revHash } = createSyntheticSmokeWorkspace(wsRoot);

    for (const mode of ["standard", "strict"]) {
      await runModeCheck(installedEntry, wsRoot, revHash, mode);
      console.log(`STDIO smoke test PASSED (${mode} mode, all 7 tools)`);
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

await main();
