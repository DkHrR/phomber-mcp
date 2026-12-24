import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPhomberAdapter } from "../../src/adapters/phomber-adapter.js";
import { createWorkspaceReader } from "../../src/workspace/index.js";
import { makeMinimalInvestigation } from "../fixtures/domain-fixtures.js";

const REPORT_ID = "xplat-report-00000000-0000-4000-8000-000000000001";

describe("Cross-platform filesystem behavior", () => {
  let baseDir: string;
  let unicodeSpaceRoot: string;
  let readOnlyFile: string | undefined;

  beforeEach(async () => {
    baseDir = await mkdtemp(path.join(tmpdir(), "phomber-mcp-xplat-"));
    unicodeSpaceRoot = path.join(baseDir, "workspace space 東京");
    const reportDir = path.join(unicodeSpaceRoot, "reports", REPORT_ID);
    await mkdir(reportDir, { recursive: true });
    readOnlyFile = path.join(reportDir, "investigation.json");
    await writeFile(readOnlyFile, JSON.stringify(makeMinimalInvestigation(REPORT_ID)), "utf8");
  });

  afterEach(async () => {
    if (readOnlyFile !== undefined) {
      await chmod(readOnlyFile, 0o644).catch(() => undefined);
    }
    await rm(baseDir, { recursive: true, force: true });
  });

  it("reads reports from paths containing spaces and Unicode characters, including read-only files", async () => {
    await chmod(readOnlyFile!, 0o444);

    const reader = createWorkspaceReader({ workspaceRoot: unicodeSpaceRoot });
    const adapter = createPhomberAdapter(reader);

    const ids = await adapter.listReportIds();
    expect(ids).toEqual([REPORT_ID]);

    const inv = await adapter.getInvestigation(REPORT_ID);
    expect(inv.reportId).toBe(REPORT_ID);
    expect(inv.document.status).toBe("complete");
  });

  it("handles OS-native directory link / Windows junction rejection and checks compiled shebang", async () => {
    const externalDir = path.join(baseDir, "external dir");
    await mkdir(externalDir, { recursive: true });
    const linkId = "link-escape-00000000-0000-4000-8000-000000000002";
    const linkTarget = path.join(unicodeSpaceRoot, "reports", linkId);

    await symlink(externalDir, linkTarget, process.platform === "win32" ? "junction" : "dir");
    const reader = createWorkspaceReader({ workspaceRoot: unicodeSpaceRoot });
    expect(await reader.listReportIds()).not.toContain(linkId);
    await expect(reader.readInvestigation(linkId)).rejects.toMatchObject({
      code: "PATH_NOT_ALLOWED",
    });

    const entryPath = path.resolve(import.meta.dirname, "../../dist/index.js");
    const entryHead = (await readFile(entryPath, "utf8")).slice(0, 32);
    expect(entryHead.startsWith("#!/usr/bin/env node")).toBe(true);
  });
});
