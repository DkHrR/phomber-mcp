import { readdir, readFile, symlink } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WorkspaceError } from "../../src/errors/workspace-error.js";
import { createWorkspaceReader, type PhomberWorkspaceReader } from "../../src/workspace/index.js";
import {
  BAD_UTF8_REPORT_ID,
  CORRUPT_REPORT_ID,
  DELETED_REPORT_ID,
  DUMMY_CREDENTIAL_SECRET,
  EMPTY_REPORT_ID,
  MISSING_FILE_REPORT_ID,
  MISSING_HASH,
  OVERSIZED_REPORT_ID,
  REPORT_A_ID,
  REPORT_B_ID,
  REVISION_HASH_A,
  SNAPSHOT_HASH_A,
  SYNTHETIC_REPORT_A,
  SYNTHETIC_REVISION_A,
  SYNTHETIC_SNAPSHOT_A,
  buildWorkspaceManifest,
  createSyntheticWorkspace,
  type SyntheticWorkspace,
} from "../fixtures/workspace-fixture.js";

function assertSafeError(error: unknown, fixture: SyntheticWorkspace): WorkspaceError {
  expect(error).toBeInstanceOf(WorkspaceError);
  const err = error as WorkspaceError;
  expect(err.message).not.toContain(DUMMY_CREDENTIAL_SECRET);
  expect(err.message).not.toContain(fixture.baseDir);
  expect(err.message).not.toContain(fixture.workspaceRoot);
  expect(err.message).not.toContain(fixture.externalDir);
  return err;
}

describe("PhomberWorkspaceReader (integration & security)", () => {
  let fixture: SyntheticWorkspace;
  let reader: PhomberWorkspaceReader;

  beforeEach(async () => {
    fixture = await createSyntheticWorkspace();
    reader = createWorkspaceReader({ workspaceRoot: fixture.workspaceRoot });
  });

  afterEach(async () => {
    await fixture.cleanup();
  });

  describe("A. Workspace resolution", () => {
    it("fails with WORKSPACE_NOT_FOUND for a missing workspace without creating it", async () => {
      const missingRoot = path.join(fixture.baseDir, "does-not-exist");
      const missingReader = createWorkspaceReader({ workspaceRoot: missingRoot });

      await expect(missingReader.listReportIds()).rejects.toSatisfy((error) => {
        const err = assertSafeError(error, fixture);
        return err.code === "WORKSPACE_NOT_FOUND";
      });

      const names = await readdir(fixture.baseDir);
      expect(names).not.toContain("does-not-exist");
    });
  });

  describe("B. Valid operations", () => {
    it("lists valid non-deleted report IDs deterministically and excludes invalid/deleted dirs", async () => {
      const ids = await reader.listReportIds();
      expect(ids).toEqual([
        REPORT_A_ID,
        BAD_UTF8_REPORT_ID,
        CORRUPT_REPORT_ID,
        EMPTY_REPORT_ID,
        REPORT_B_ID,
        OVERSIZED_REPORT_ID,
      ]);
      expect(ids).not.toContain(DELETED_REPORT_ID);
      expect(ids).not.toContain(MISSING_FILE_REPORT_ID);
      expect(ids).not.toContain("INVALID_UPPERCASE_ID");
    });

    it("reads valid investigation, revision, and snapshot documents as raw JSON", async () => {
      const investigation = await reader.readInvestigation(REPORT_A_ID);
      expect(investigation).toEqual(SYNTHETIC_REPORT_A);

      const revision = await reader.readRevision(REPORT_A_ID, REVISION_HASH_A);
      expect(revision).toEqual(SYNTHETIC_REVISION_A);

      const snapshot = await reader.readSnapshot(REPORT_A_ID, SNAPSHOT_HASH_A);
      expect(snapshot).toEqual(SYNTHETIC_SNAPSHOT_A);
    });

    it("lists valid revision hashes safely, returns [] when revisions/ is absent, and skips non-hash/linked files", async () => {
      const { link, writeFile } = await import("node:fs/promises");
      // Report B has no revisions/ directory.
      await expect(reader.listRevisionHashes(REPORT_B_ID)).resolves.toEqual([]);
      // Missing report still rejects with REPORT_NOT_FOUND.
      await expect(reader.listRevisionHashes(MISSING_FILE_REPORT_ID)).rejects.toMatchObject({
        code: "REPORT_NOT_FOUND",
      });

      const revisionsDir = path.join(fixture.workspaceRoot, "reports", REPORT_A_ID, "revisions");
      await writeFile(path.join(revisionsDir, "notes.txt"), "ignored", "utf8");
      const hardLinkName = `${"9".repeat(64)}.json`;
      try {
        await link(fixture.externalSecretFile, path.join(revisionsDir, hardLinkName));
      } catch {
        // Ignore EXDEV/EPERM on environments restricting cross-dir hard links.
      }

      const hashes = await reader.listRevisionHashes(REPORT_A_ID);
      expect(hashes).toContain(REVISION_HASH_A);
      expect(hashes).not.toContain(hardLinkName.slice(0, -5));
      expect(hashes.every((h) => /^[a-f0-9]{64}$/.test(h))).toBe(true);
    });
  });

  describe("C. Path containment and symlink/junction rejection", () => {
    it("rejects traversal, separators, absolute paths, drive/UNC/ADS syntax, and forbidden filenames", async () => {
      const badReportIds = [
        "../credentials.json",
        "..\\credentials.json",
        "../../external/outside.json",
        fixture.externalSecretFile,
        "/etc/passwd",
        "C:\\Windows\\System32",
        "\\\\server\\share\\file",
        "report-id:stream",
        `${REPORT_A_ID}/index.html`,
        `${REPORT_A_ID}\\investigation.json`,
        `${REPORT_A_ID}\0.json`,
        "credentials.json",
        ".env",
        "search.sqlite",
        "../ws-evil",
      ];

      for (const badId of badReportIds) {
        await expect(reader.readInvestigation(badId)).rejects.toSatisfy((error) => {
          const err = assertSafeError(error, fixture);
          return err.code === "PATH_NOT_ALLOWED" || err.code === "INVALID_REPORT_ID";
        });
      }

      // "deleted" is syntactically a valid 7-char report ID, so it resolves only to
      // reports/deleted/investigation.json (missing) and NEVER to workspaceRoot/deleted/.
      await expect(reader.readInvestigation("deleted")).rejects.toSatisfy((error) => {
        const err = assertSafeError(error, fixture);
        return err.code === "REPORT_NOT_FOUND";
      });

      const badHashes = [
        "../investigation",
        "..\\..\\credentials",
        "a".repeat(63) + "/b",
        "a".repeat(60) + ":ads",
        "not-a-sha256",
      ];
      for (const badHash of badHashes) {
        await expect(reader.readRevision(REPORT_A_ID, badHash)).rejects.toSatisfy((error) => {
          const err = assertSafeError(error, fixture);
          return err.code === "PATH_NOT_ALLOWED" || err.code === "INVALID_CONTENT_HASH";
        });
        await expect(reader.readSnapshot(REPORT_A_ID, badHash)).rejects.toSatisfy((error) => {
          const err = assertSafeError(error, fixture);
          return err.code === "PATH_NOT_ALLOWED" || err.code === "INVALID_CONTENT_HASH";
        });
      }
    });

    it("blocks reading deleted reports via marker check without exposing marker or report contents", async () => {
      await expect(reader.readInvestigation(DELETED_REPORT_ID)).rejects.toSatisfy((error) => {
        const err = assertSafeError(error, fixture);
        return err.code === "REPORT_NOT_FOUND";
      });
    });

    it("rejects directory symlinks / Windows junctions pointing outside the workspace", async () => {
      const junctionId = "linked-escape-00000000-0000-4000-8000-000000000099";
      const linkPath = path.join(fixture.workspaceRoot, "reports", junctionId);
      await symlink(
        fixture.externalDir,
        linkPath,
        process.platform === "win32" ? "junction" : "dir",
      );

      // listReportIds must skip the linked directory.
      const ids = await reader.listReportIds();
      expect(ids).not.toContain(junctionId);

      // Direct reads must fail closed with PATH_NOT_ALLOWED.
      await expect(reader.readInvestigation(junctionId)).rejects.toSatisfy((error) => {
        const err = assertSafeError(error, fixture);
        return err.code === "PATH_NOT_ALLOWED";
      });
    });

    it("rejects a workspace root that is itself a symlink/junction", async () => {
      const linkedRoot = path.join(fixture.baseDir, "ws-root-link");
      await symlink(
        fixture.workspaceRoot,
        linkedRoot,
        process.platform === "win32" ? "junction" : "dir",
      );

      const linkedReader = createWorkspaceReader({ workspaceRoot: linkedRoot });
      await expect(linkedReader.listReportIds()).rejects.toSatisfy((error) => {
        const err = assertSafeError(error, fixture);
        return err.code === "PATH_NOT_ALLOWED";
      });
    });

    it("rejects a symlinked investigation.json when OS permits creating file symlinks", async () => {
      const linkedFileReportId = "linked-file-00000000-0000-4000-8000-000000000098";
      const reportDir = path.join(fixture.workspaceRoot, "reports", linkedFileReportId);
      const { mkdir } = await import("node:fs/promises");
      await mkdir(reportDir, { recursive: true });
      const targetLink = path.join(reportDir, "investigation.json");

      let created = false;
      try {
        await symlink(fixture.externalSecretFile, targetLink, "file");
        created = true;
      } catch (error: unknown) {
        const code = (error as NodeJS.ErrnoException).code;
        if (process.platform === "win32" && (code === "EPERM" || code === "EACCES")) {
          // Documented Windows limitation: unprivileged file symlinks require Developer Mode or elevation.
          return;
        }
        throw error;
      }

      expect(created).toBe(true);
      await expect(reader.readInvestigation(linkedFileReportId)).rejects.toSatisfy((error) => {
        const err = assertSafeError(error, fixture);
        return err.code === "PATH_NOT_ALLOWED";
      });
    });

    it("rejects real hard-linked investigation.json files via single-link policy", async () => {
      const hardLinkReportId = "hard-linked-00000000-0000-4000-8000-000000000097";
      const reportDir = path.join(fixture.workspaceRoot, "reports", hardLinkReportId);
      const { link, mkdir } = await import("node:fs/promises");
      await mkdir(reportDir, { recursive: true });
      const targetHardLink = path.join(reportDir, "investigation.json");

      let created = false;
      try {
        await link(fixture.externalSecretFile, targetHardLink);
        created = true;
      } catch (error: unknown) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "EXDEV" || code === "EPERM" || code === "EACCES") {
          return;
        }
        throw error;
      }

      expect(created).toBe(true);

      // listReportIds must skip the hard-linked report file.
      const ids = await reader.listReportIds();
      expect(ids).not.toContain(hardLinkReportId);

      // Direct read must fail closed with UNSAFE_FILE_TYPE and never expose dummy secrets.
      await expect(reader.readInvestigation(hardLinkReportId)).rejects.toSatisfy((error) => {
        const err = assertSafeError(error, fixture);
        return err.code === "UNSAFE_FILE_TYPE";
      });
    });
  });

  describe("D. File handling and bounds", () => {
    it("handles missing files, malformed JSON, empty files, invalid UTF-8, and oversized files", async () => {
      await expect(reader.readInvestigation(MISSING_FILE_REPORT_ID)).rejects.toMatchObject({
        code: "REPORT_NOT_FOUND",
      });
      await expect(reader.readRevision(REPORT_A_ID, MISSING_HASH)).rejects.toMatchObject({
        code: "REPORT_NOT_FOUND",
      });
      await expect(reader.readSnapshot(REPORT_A_ID, MISSING_HASH)).rejects.toMatchObject({
        code: "REPORT_NOT_FOUND",
      });

      await expect(reader.readInvestigation(CORRUPT_REPORT_ID)).rejects.toSatisfy((error) => {
        const err = assertSafeError(error, fixture);
        return err.code === "INVALID_JSON";
      });
      await expect(reader.readInvestigation(EMPTY_REPORT_ID)).rejects.toSatisfy((error) => {
        const err = assertSafeError(error, fixture);
        return err.code === "INVALID_JSON";
      });
      await expect(reader.readInvestigation(BAD_UTF8_REPORT_ID)).rejects.toSatisfy((error) => {
        const err = assertSafeError(error, fixture);
        return err.code === "INVALID_ENCODING";
      });

      const tightReader = createWorkspaceReader({
        workspaceRoot: fixture.workspaceRoot,
        maxInvestigationBytes: 1024,
      });
      await expect(tightReader.readInvestigation(OVERSIZED_REPORT_ID)).rejects.toSatisfy(
        (error) => {
          const err = assertSafeError(error, fixture);
          return err.code === "FILE_TOO_LARGE";
        },
      );
    });

    it("enforces bounded directory enumeration", async () => {
      const tinyEnumReader = createWorkspaceReader({
        workspaceRoot: fixture.workspaceRoot,
        maxDirectoryEntries: 2,
      });
      await expect(tinyEnumReader.listReportIds()).rejects.toMatchObject({
        code: "FILE_TOO_LARGE",
      });
    });

    it("propagates unexpected containment errors during listReportIds instead of swallowing them", async () => {
      const { lstat: realLstat, realpath: realRealpath } = await import("node:fs/promises");
      const injectedReader = createWorkspaceReader(
        { workspaceRoot: fixture.workspaceRoot },
        {},
        {
          platform: process.platform,
          containmentFs: {
            lstat: (targetPath, options) => {
              if (targetPath.endsWith("investigation.json")) {
                return Promise.reject(Object.assign(new Error("raw os path"), { code: "EACCES" }));
              }
              return realLstat(targetPath, options);
            },
            realpath: (targetPath) => realRealpath(targetPath),
          },
        },
      );

      await expect(injectedReader.listReportIds()).rejects.toSatisfy((error) => {
        const err = assertSafeError(error, fixture);
        return err.code === "PERMISSION_DENIED";
      });
    });

    it("propagates unexpected containment errors during listRevisionHashes for directory and entry lstat", async () => {
      const { lstat: realLstat, realpath: realRealpath } = await import("node:fs/promises");
      const dirDenyReader = createWorkspaceReader(
        { workspaceRoot: fixture.workspaceRoot },
        {},
        {
          platform: process.platform,
          containmentFs: {
            lstat: (targetPath, options) => {
              if (
                targetPath.endsWith(`${path.sep}revisions`) ||
                targetPath.endsWith("/revisions")
              ) {
                return Promise.reject(Object.assign(new Error("raw dir path"), { code: "EACCES" }));
              }
              return realLstat(targetPath, options);
            },
            realpath: (targetPath) => realRealpath(targetPath),
          },
        },
      );
      await expect(dirDenyReader.listRevisionHashes(REPORT_A_ID)).rejects.toSatisfy((error) => {
        const err = assertSafeError(error, fixture);
        return err.code === "PERMISSION_DENIED";
      });

      const entryDenyReader = createWorkspaceReader(
        { workspaceRoot: fixture.workspaceRoot },
        {},
        {
          platform: process.platform,
          containmentFs: {
            lstat: (targetPath, options) => {
              if (targetPath.endsWith(`${REVISION_HASH_A}.json`)) {
                return Promise.reject(
                  Object.assign(new Error("raw entry path"), { code: "EACCES" }),
                );
              }
              return realLstat(targetPath, options);
            },
            realpath: (targetPath) => realRealpath(targetPath),
          },
        },
      );
      await expect(entryDenyReader.listRevisionHashes(REPORT_A_ID)).rejects.toSatisfy((error) => {
        const err = assertSafeError(error, fixture);
        return err.code === "PERMISSION_DENIED";
      });
    });
  });

  describe("E. Privacy & read-only guarantees", () => {
    it("leaves the synthetic workspace manifest byte-for-byte identical after all read operations", async () => {
      const before = await buildWorkspaceManifest(fixture.workspaceRoot);

      const ids = await reader.listReportIds();
      expect(ids).toContain(REPORT_A_ID);
      const inv = await reader.readInvestigation(REPORT_A_ID);
      const rev = await reader.readRevision(REPORT_A_ID, REVISION_HASH_A);
      const snap = await reader.readSnapshot(REPORT_A_ID, SNAPSHOT_HASH_A);

      // Ensure dummy secrets never leak into returned data.
      expect(JSON.stringify({ ids, inv, rev, snap })).not.toContain(DUMMY_CREDENTIAL_SECRET);

      // Trigger negative paths as well.
      await reader.readInvestigation(DELETED_REPORT_ID).catch(() => undefined);
      await reader.readInvestigation(CORRUPT_REPORT_ID).catch(() => undefined);
      await reader.readInvestigation("../credentials.json").catch(() => undefined);

      const after = await buildWorkspaceManifest(fixture.workspaceRoot);
      expect(after).toEqual(before);
    });

    it("does not expose generic readFile or mutating APIs and imports no write/exec/net modules", async () => {
      const readerPrototypeKeys = Object.getOwnPropertyNames(Object.getPrototypeOf(reader));
      expect(readerPrototypeKeys).not.toContain("readFile");
      expect(readerPrototypeKeys).not.toContain("writeFile");
      expect(readerPrototypeKeys).not.toContain("deleteReport");

      const sourceFiles = [
        "src/config/workspace.ts",
        "src/errors/workspace-error.ts",
        "src/workspace/path-containment.ts",
        "src/workspace/read-only-fs.ts",
        "src/workspace/reader.ts",
        "src/workspace/index.ts",
      ];

      const forbiddenPatterns = [
        /\bwriteFile\b/,
        /\bappendFile\b/,
        /\bmkdir\b/,
        /\bunlink\b/,
        /\brename\b/,
        /\bchmod\b/,
        /\brm\s*\(/,
        /node:child_process/,
        /node:http/,
        /node:https/,
        /node:net/,
        /node:sqlite/,
        /\bfetch\s*\(/,
      ];

      for (const rel of sourceFiles) {
        const content = await readFile(path.resolve(import.meta.dirname, "../../", rel), "utf8");
        for (const pattern of forbiddenPatterns) {
          expect(content, `${rel} matched forbidden pattern ${pattern}`).not.toMatch(pattern);
        }
      }
    });
  });
});
