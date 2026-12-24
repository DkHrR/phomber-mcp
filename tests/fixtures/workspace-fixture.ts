import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

export const DUMMY_CREDENTIAL_SECRET = "DUMMY_DEEPSEEK_KEY_NEVER_EXPOSE_987654321";

export const REPORT_A_ID = "avery-example-00000000-0000-4000-8000-000000000001";
export const REPORT_B_ID = "jordan-sample-00000000-0000-4000-8000-000000000002";
export const DELETED_REPORT_ID = "deleted-case-00000000-0000-4000-8000-000000000003";
export const CORRUPT_REPORT_ID = "corrupt-case-00000000-0000-4000-8000-000000000004";
export const EMPTY_REPORT_ID = "empty-case-00000000-0000-4000-8000-000000000005";
export const BAD_UTF8_REPORT_ID = "bad-utf8-case-00000000-0000-4000-8000-000000000006";
export const OVERSIZED_REPORT_ID = "oversized-case-00000000-0000-4000-8000-000000000007";
export const MISSING_FILE_REPORT_ID = "missing-file-00000000-0000-4000-8000-000000000008";

export const REVISION_HASH_A = "a".repeat(64);
export const SNAPSHOT_HASH_A = "b".repeat(64);
export const MISSING_HASH = "c".repeat(64);

export interface SyntheticInvestigationPayload {
  schema_version: "1.0";
  id: string;
  created_at: string;
  updated_at: string;
  status: string;
  input: {
    schema_version: "1.0";
    subject: { name: string };
  };
  summary: string;
}

export const SYNTHETIC_REPORT_A: SyntheticInvestigationPayload = {
  schema_version: "1.0",
  id: REPORT_A_ID,
  created_at: "2026-11-18T09:00:00.000Z",
  updated_at: "2026-11-18T09:10:00.000Z",
  status: "complete",
  input: {
    schema_version: "1.0",
    subject: { name: "Avery Example" },
  },
  summary: "Synthetic fixture report A for automated read-only testing.",
};

export const SYNTHETIC_REPORT_B: SyntheticInvestigationPayload = {
  schema_version: "1.0",
  id: REPORT_B_ID,
  created_at: "2026-11-19T10:00:00.000Z",
  updated_at: "2026-11-19T10:05:00.000Z",
  status: "partial",
  input: {
    schema_version: "1.0",
    subject: { name: "Jordan Sample" },
  },
  summary: "Synthetic fixture report B for deterministic ordering tests.",
};

export const SYNTHETIC_REVISION_A = {
  ...SYNTHETIC_REPORT_A,
  updated_at: "2026-11-18T09:02:00.000Z",
  status: "partial",
};

export const SYNTHETIC_SNAPSHOT_A = {
  source: "https://example.org/profile/avery-example",
  retrieved_at: "2026-11-18T09:01:00.000Z",
  synthetic: true,
};

export interface WorkspaceManifestEntry {
  readonly relativePath: string;
  readonly kind: "dir" | "file";
  readonly size: number;
  readonly mtimeMs: number;
  readonly sha256: string | null;
}

export interface SyntheticWorkspace {
  readonly baseDir: string;
  readonly workspaceRoot: string;
  readonly prefixCollisionDir: string;
  readonly externalDir: string;
  readonly externalSecretFile: string;
  readonly cleanup: () => Promise<void>;
}

/**
 * Creates an isolated temporary PH0MBER-like workspace with strictly synthetic
 * dummy data, forbidden files, malformed payloads, and an external sibling dir
 * (including a prefix-colliding name) for containment tests.
 */
export async function createSyntheticWorkspace(): Promise<SyntheticWorkspace> {
  const baseDir = await mkdtemp(path.join(tmpdir(), "phomber-mcp-fixture-"));
  const workspaceRoot = path.join(baseDir, "ws");
  const prefixCollisionDir = path.join(baseDir, "ws-evil");
  const externalDir = path.join(baseDir, "external");
  const externalSecretFile = path.join(externalDir, "outside.json");

  await mkdir(path.join(workspaceRoot, "reports"), { recursive: true });
  await mkdir(path.join(workspaceRoot, "deleted"), { recursive: true });
  await mkdir(path.join(workspaceRoot, "cache"), { recursive: true });
  await mkdir(path.join(workspaceRoot, "logs"), { recursive: true });
  await mkdir(prefixCollisionDir, { recursive: true });
  await mkdir(externalDir, { recursive: true });

  // External & prefix-collision files (must never be readable).
  await writeFile(externalSecretFile, JSON.stringify({ secret: DUMMY_CREDENTIAL_SECRET }), "utf8");
  await writeFile(
    path.join(prefixCollisionDir, "investigation.json"),
    JSON.stringify({ secret: DUMMY_CREDENTIAL_SECRET }),
    "utf8",
  );

  // Forbidden root files containing unmistakable dummy secrets.
  await writeFile(
    path.join(workspaceRoot, "credentials.json"),
    JSON.stringify({ deepseek: DUMMY_CREDENTIAL_SECRET }),
    "utf8",
  );
  await writeFile(
    path.join(workspaceRoot, ".env"),
    `DEEPSEEK_API_KEY=${DUMMY_CREDENTIAL_SECRET}\n`,
    "utf8",
  );
  await writeFile(
    path.join(workspaceRoot, "config.json"),
    JSON.stringify({ schema_version: "1.0", note: DUMMY_CREDENTIAL_SECRET }),
    "utf8",
  );
  await writeFile(
    path.join(workspaceRoot, "search.sqlite"),
    "synthetic sqlite placeholder",
    "utf8",
  );
  await writeFile(
    path.join(workspaceRoot, "history.json"),
    JSON.stringify([DUMMY_CREDENTIAL_SECRET]),
    "utf8",
  );
  await writeFile(
    path.join(workspaceRoot, "unrelated.json"),
    JSON.stringify({ secret: DUMMY_CREDENTIAL_SECRET }),
    "utf8",
  );

  // Valid Report A with revision, snapshot, HTML, and .write-lock.
  const reportADir = path.join(workspaceRoot, "reports", REPORT_A_ID);
  await mkdir(path.join(reportADir, "revisions"), { recursive: true });
  await mkdir(path.join(reportADir, "snapshots"), { recursive: true });
  await mkdir(path.join(reportADir, ".write-lock"), { recursive: true });
  await writeFile(
    path.join(reportADir, "investigation.json"),
    JSON.stringify(SYNTHETIC_REPORT_A, null, 2),
    "utf8",
  );
  await writeFile(
    path.join(reportADir, "index.html"),
    "<html><body>synthetic report</body></html>",
    "utf8",
  );
  await writeFile(
    path.join(reportADir, "revisions", `${REVISION_HASH_A}.json`),
    JSON.stringify(SYNTHETIC_REVISION_A, null, 2),
    "utf8",
  );
  await writeFile(
    path.join(reportADir, "snapshots", `${SNAPSHOT_HASH_A}.json`),
    JSON.stringify(SYNTHETIC_SNAPSHOT_A, null, 2),
    "utf8",
  );

  // Valid Report B.
  const reportBDir = path.join(workspaceRoot, "reports", REPORT_B_ID);
  await mkdir(reportBDir, { recursive: true });
  await writeFile(
    path.join(reportBDir, "investigation.json"),
    JSON.stringify(SYNTHETIC_REPORT_B, null, 2),
    "utf8",
  );

  // Deleted report (marker exists in deleted/).
  const deletedDir = path.join(workspaceRoot, "reports", DELETED_REPORT_ID);
  await mkdir(deletedDir, { recursive: true });
  await writeFile(
    path.join(deletedDir, "investigation.json"),
    JSON.stringify({ secret: DUMMY_CREDENTIAL_SECRET }),
    "utf8",
  );
  await writeFile(
    path.join(workspaceRoot, "deleted", `${DELETED_REPORT_ID}.json`),
    JSON.stringify({ id: DELETED_REPORT_ID, deleted_at: "2026-11-20T00:00:00.000Z" }),
    "utf8",
  );

  // Invalid identifier directory and regular file in reports/.
  const badDir = path.join(workspaceRoot, "reports", "INVALID_UPPERCASE_ID");
  await mkdir(badDir, { recursive: true });
  await writeFile(path.join(badDir, "investigation.json"), JSON.stringify({ ignored: true }));
  await writeFile(path.join(workspaceRoot, "reports", "stray-file.json"), "{}");

  // Malformed JSON report.
  const corruptDir = path.join(workspaceRoot, "reports", CORRUPT_REPORT_ID);
  await mkdir(corruptDir, { recursive: true });
  await writeFile(path.join(corruptDir, "investigation.json"), "{ invalid json", "utf8");

  // Empty JSON report.
  const emptyDir = path.join(workspaceRoot, "reports", EMPTY_REPORT_ID);
  await mkdir(emptyDir, { recursive: true });
  await writeFile(path.join(emptyDir, "investigation.json"), "", "utf8");

  // Invalid UTF-8 report.
  const badUtf8Dir = path.join(workspaceRoot, "reports", BAD_UTF8_REPORT_ID);
  await mkdir(badUtf8Dir, { recursive: true });
  await writeFile(
    path.join(badUtf8Dir, "investigation.json"),
    Buffer.from([0x7b, 0xff, 0xfe, 0x7d]),
  );

  // Oversized report (4 KiB payload for testing tight caps cleanly).
  const oversizedDir = path.join(workspaceRoot, "reports", OVERSIZED_REPORT_ID);
  await mkdir(oversizedDir, { recursive: true });
  await writeFile(
    path.join(oversizedDir, "investigation.json"),
    JSON.stringify({ padding: "x".repeat(4096) }),
    "utf8",
  );

  // Directory missing investigation.json.
  await mkdir(path.join(workspaceRoot, "reports", MISSING_FILE_REPORT_ID), { recursive: true });

  return {
    baseDir,
    workspaceRoot,
    prefixCollisionDir,
    externalDir,
    externalSecretFile,
    cleanup: async () => {
      await rm(baseDir, { recursive: true, force: true });
    },
  };
}

/**
 * Computes a deterministic manifest of all entries under `rootDir` (paths,
 * types, sizes, mtimeMs, and SHA-256 hashes of file contents). Access times
 * (`atime`) are intentionally excluded.
 */
export async function buildWorkspaceManifest(
  rootDir: string,
): Promise<readonly WorkspaceManifestEntry[]> {
  const entries: WorkspaceManifestEntry[] = [];

  async function walk(currentDir: string): Promise<void> {
    const names = (await readdir(currentDir)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const name of names) {
      const fullPath = path.join(currentDir, name);
      const relativePath = path.relative(rootDir, fullPath).replaceAll("\\", "/");
      const info = await stat(fullPath);
      if (info.isDirectory()) {
        entries.push({
          relativePath,
          kind: "dir",
          size: 0,
          mtimeMs: info.mtimeMs,
          sha256: null,
        });
        await walk(fullPath);
      } else if (info.isFile()) {
        const content = await readFile(fullPath);
        const sha256 = createHash("sha256").update(content).digest("hex");
        entries.push({
          relativePath,
          kind: "file",
          size: info.size,
          mtimeMs: info.mtimeMs,
          sha256,
        });
      }
    }
  }

  await walk(rootDir);
  return entries.sort((a, b) =>
    a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0,
  );
}
