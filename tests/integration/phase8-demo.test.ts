import { execFileSync } from "node:child_process";
import { existsSync, linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterEach, describe, expect, it } from "vitest";

const repoRoot = path.resolve(import.meta.dirname, "../..");
const demoScript = path.join(repoRoot, "scripts", "demo-workspace.mjs");

const DEMO_SENTINELS = [
  "avery.demo@example.invalid",
  "+1-555-010-7744",
  "sk_live_DEMO_SENTINEL_99887766",
  "DEMO_QUERY_SECRET_554433",
  "DEMO_FRAG_TOKEN_221100",
  "DEMO_CUSTOM_SECRET_112233",
  "C:\\Users\\demo-user\\secret.json",
  "/home/demo-user/.phomber/credentials.json",
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk",
  "javascript:alert",
];

describe("Phase 8 demo workspace, Antigravity config, and session-restart integration", () => {
  let tempRoot: string | undefined;

  afterEach(() => {
    if (tempRoot !== undefined) {
      rmSync(tempRoot, { recursive: true, force: true });
      tempRoot = undefined;
    }
  });

  it("preserves an unrelated directory during setup and cleanup", () => {
    tempRoot = mkdtempSync(path.join(tmpdir(), "phomber-mcp demo guard "));
    const dir = tempRoot;
    const keep = path.join(dir, "keep.txt");
    writeFileSync(keep, "preserve");
    const run = (cmd: string) =>
      execFileSync(process.execPath, [demoScript, cmd, "--dir", dir], { stdio: "pipe" });

    expect(() => run("setup")).toThrow(/already exists/);
    expect(readFileSync(keep, "utf8")).toBe("preserve");
    writeFileSync(path.join(tempRoot, ".phomber-mcp-demo-marker"), "unrelated");
    expect(() => run("clean")).toThrow(/valid demo marker/);
    expect(readFileSync(keep, "utf8")).toBe("preserve");

    // Reject malformed --dir arguments instead of silently falling back to default .demo.
    expect(() =>
      execFileSync(process.execPath, [demoScript, "setup", "--dir"], { stdio: "pipe" }),
    ).toThrow(/Expected --dir/);
    expect(() =>
      execFileSync(process.execPath, [demoScript, "setup", "--dir", "--other"], { stdio: "pipe" }),
    ).toThrow(/Expected --dir/);
    expect(() =>
      execFileSync(process.execPath, [demoScript, "setup", "extra"], { stdio: "pipe" }),
    ).toThrow(/Expected --dir/);
  });

  it("refuses repeated setup and hard-linked marker cleanup", () => {
    tempRoot = mkdtempSync(path.join(tmpdir(), "phomber-mcp demo repeat "));
    const demoDir = path.join(tempRoot, "demo");
    execFileSync(process.execPath, [demoScript, "setup", "--dir", demoDir], { cwd: repoRoot });

    const extra = path.join(demoDir, "extra.txt");
    writeFileSync(extra, "keep-me");
    expect(() =>
      execFileSync(process.execPath, [demoScript, "setup", "--dir", demoDir], {
        cwd: repoRoot,
        stdio: "pipe",
      }),
    ).toThrow(/already exists/);
    expect(readFileSync(extra, "utf8")).toBe("keep-me");

    // Hard-linked marker must be rejected by clean.
    const linked = path.join(tempRoot, "linked-marker");
    linkSync(path.join(demoDir, ".phomber-mcp-demo-marker"), linked);
    expect(() =>
      execFileSync(process.execPath, [demoScript, "clean", "--dir", demoDir], {
        cwd: repoRoot,
        stdio: "pipe",
      }),
    ).toThrow(/valid demo marker/);
    expect(readFileSync(extra, "utf8")).toBe("keep-me");
    rmSync(linked, { force: true });

    execFileSync(process.execPath, [demoScript, "clean", "--dir", demoDir], { cwd: repoRoot });
    expect(existsSync(demoDir)).toBe(false);
  });

  it("sets up, verifies, and cleans a demo workspace under a path with spaces, and checks session restart", async () => {
    tempRoot = mkdtempSync(path.join(tmpdir(), "phomber-mcp p8 demo "));
    const demoDir = path.join(tempRoot, "demo space");

    execFileSync(process.execPath, [demoScript, "setup", "--dir", demoDir], { cwd: repoRoot });
    execFileSync(process.execPath, [demoScript, "verify", "--dir", demoDir], { cwd: repoRoot });

    const configPath = path.join(demoDir, ".agents", "mcp_config.json");
    expect(existsSync(configPath)).toBe(true);
    const config = JSON.parse(readFileSync(configPath, "utf8")) as {
      mcpServers: {
        "phomber-mcp": {
          command: string;
          args: string[];
          env: Record<string, string>;
        };
      };
    };
    const srv = config.mcpServers["phomber-mcp"];
    expect(srv.command).toBe(process.execPath);
    expect(srv.args[0]).toBe(path.join(repoRoot, "dist", "index.js"));
    expect(srv.env["PHOMBER_HOME"]).toBe(path.join(demoDir, "workspace"));
    expect(srv.env["PHOMBER_MCP_PRIVACY_MODE"]).toBe("strict");

    const inheritedEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined) {
        inheritedEnv[k] = v;
      }
    }

    // Launch real STDIO server from the generated Antigravity config (Session 1).
    let stderr1 = "";
    const t1 = new StdioClientTransport({
      command: srv.command,
      args: srv.args,
      env: { ...inheritedEnv, ...srv.env },
      stderr: "pipe",
    });
    t1.stderr?.on("data", (chunk: Buffer | string) => {
      stderr1 += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    });
    const c1 = new Client({ name: "p8-s1", version: "0.1.0" });
    await c1.connect(t1);

    let session1OpaqueId = "";
    try {
      const list = await c1.callTool({ name: "list_reports", arguments: { limit: 10 } });
      expect(list.isError).not.toBe(true);
      const reports = (list.structuredContent as { reports: { report_id: string }[] }).reports;
      expect(reports).toHaveLength(3);
      session1OpaqueId = reports[0]!.report_id;
      expect(session1OpaqueId).toMatch(/^rpt_[a-f0-9]{16}$/);

      const rep = await c1.callTool({
        name: "get_report",
        arguments: { report_id: session1OpaqueId },
      });
      expect(rep.isError).not.toBe(true);

      // Verify Project Helios search yields 2 hits and quarantined Crossref publication drops first score to 5.
      const search = await c1.callTool({
        name: "search_reports",
        arguments: { query: "Project Helios", limit: 10 },
      });
      expect(search.isError).not.toBe(true);
      const searchBody = search.structuredContent as {
        query_terms: string[];
        results: { score: number; snippets: unknown[] }[];
      };
      expect(searchBody.query_terms).toEqual([]);
      expect(searchBody.results).toHaveLength(2);
      expect(searchBody.results.map((r) => r.score)).toEqual([5, 4]);
      expect(searchBody.results.every((r) => r.snippets.length === 0)).toBe(true);

      const combined = JSON.stringify([list, rep, search]);
      for (const sentinel of DEMO_SENTINELS) {
        expect(combined).not.toContain(sentinel);
      }
    } finally {
      await c1.close();
    }
    expect(stderr1).toBe("");

    // Restart server (Session 2): prior session's opaque token must fail safely with REPORT_NOT_FOUND.
    let stderr2 = "";
    const t2 = new StdioClientTransport({
      command: srv.command,
      args: srv.args,
      env: { ...inheritedEnv, ...srv.env },
      stderr: "pipe",
    });
    t2.stderr?.on("data", (chunk: Buffer | string) => {
      stderr2 += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    });
    const c2 = new Client({ name: "p8-s2", version: "0.1.0" });
    await c2.connect(t2);
    try {
      const staleTokenRes = await c2.callTool({
        name: "get_report",
        arguments: { report_id: session1OpaqueId },
      });
      expect(staleTokenRes.isError).toBe(true);
      expect(staleTokenRes.structuredContent).toMatchObject({
        error: { code: "REPORT_NOT_FOUND" },
      });
    } finally {
      await c2.close();
    }
    expect(stderr2).toBe("");

    // Clean removes the demo directory cleanly.
    execFileSync(process.execPath, [demoScript, "clean", "--dir", demoDir], { cwd: repoRoot });
    expect(existsSync(demoDir)).toBe(false);
  });
});
