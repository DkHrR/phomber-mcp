import {
  resolveWorkspaceConfig,
  type WorkspaceConfig,
  type WorkspaceConfigInput,
  type WorkspaceConfigRuntimeOptions,
} from "../config/workspace.js";
import { WorkspaceError } from "../errors/workspace-error.js";
import {
  DEFAULT_CONTAINMENT_FS,
  DELETED_DIR,
  INVESTIGATION_FILE,
  REPORT_ID_PATTERN,
  REPORTS_DIR,
  REVISIONS_DIR,
  SNAPSHOTS_DIR,
  isReportMarkedDeleted,
  isReportMarkedDeletedInDir,
  resolveContainedDirectory,
  resolveContainedFile,
  validateContentHash,
  validateReportId,
  verifyContainedLeafFile,
  verifyIntermediateDirectory,
  type ContainmentFs,
} from "./path-containment.js";
import {
  listBoundedDirectoryNames,
  listBoundedFileNames,
  readBoundedJsonFile,
  type ReadOnlyFsOps,
} from "./read-only-fs.js";

export interface WorkspaceReaderDependencies {
  readonly containmentFs?: ContainmentFs;
  readonly readOnlyFs?: ReadOnlyFsOps;
  readonly platform?: NodeJS.Platform;
}

/**
 * Strictly read-only, allowlisted reader for existing PH0MBER Gen2 workspaces.
 *
 * Intentionally exposes NO generic `readFile(path)` method, NO write methods,
 * NO lock/migration methods, NO SQLite access, and NO access to credentials,
 * config, logs, cache, history, exports, or deleted-report contents.
 *
 * All returned JSON payloads are typed `unknown` until Phase 3B schema validation.
 */
export class PhomberWorkspaceReader {
  private readonly config: WorkspaceConfig;
  private readonly deps: WorkspaceReaderDependencies;

  constructor(config: WorkspaceConfig, deps: WorkspaceReaderDependencies = {}) {
    this.config = Object.freeze({ ...config });
    this.deps = deps;
  }

  private get containmentOptions() {
    return {
      ...(this.deps.platform !== undefined ? { platform: this.deps.platform } : {}),
      ...(this.deps.containmentFs !== undefined ? { fs: this.deps.containmentFs } : {}),
    };
  }

  private async assertNotDeleted(reportId: string): Promise<void> {
    const deleted = await isReportMarkedDeleted(
      this.config.workspaceRoot,
      reportId,
      this.containmentOptions,
    );
    if (deleted) {
      throw new WorkspaceError("REPORT_NOT_FOUND", "Requested report is unavailable.");
    }
  }

  /**
   * Lists valid, non-deleted PH0MBER report directory IDs in deterministic
   * lexicographical order without reading report contents.
   */
  async listReportIds(): Promise<readonly string[]> {
    const platform = this.containmentOptions.platform ?? process.platform;
    const fs = this.containmentOptions.fs ?? DEFAULT_CONTAINMENT_FS;

    const reportsDirReal = await resolveContainedDirectory(
      this.config.workspaceRoot,
      [REPORTS_DIR],
      {
        missingCode: "WORKSPACE_NOT_FOUND",
        ...this.containmentOptions,
      },
    );

    let deletedDirReal: string | undefined;
    try {
      deletedDirReal = await resolveContainedDirectory(this.config.workspaceRoot, [DELETED_DIR], {
        missingCode: "REPORT_NOT_FOUND",
        ...this.containmentOptions,
      });
    } catch (error: unknown) {
      if (!(error instanceof WorkspaceError && error.code === "REPORT_NOT_FOUND")) {
        throw error;
      }
    }

    const dirNames = await listBoundedDirectoryNames(
      reportsDirReal,
      this.config.maxDirectoryEntries,
      this.deps.readOnlyFs,
    );

    const validIds: string[] = [];
    for (const name of dirNames) {
      if (!REPORT_ID_PATTERN.test(name)) {
        continue;
      }

      if (deletedDirReal !== undefined) {
        const deleted = await isReportMarkedDeletedInDir(deletedDirReal, name, platform, fs);
        if (deleted) {
          continue;
        }
      }

      try {
        // Reuse verified reportsDirReal within this single request only (zero cross-request caching)
        // while still verifying every report directory and leaf file against symlinks/junctions/nlink.
        const reportDirReal = await verifyIntermediateDirectory(
          reportsDirReal,
          name,
          "REPORT_NOT_FOUND",
          platform,
          fs,
        );
        await verifyContainedLeafFile(reportDirReal, INVESTIGATION_FILE, platform, fs);
        validIds.push(name);
      } catch (error: unknown) {
        // Ignore directories that lack a valid regular investigation.json or contain symlinks.
        if (
          error instanceof WorkspaceError &&
          (error.code === "REPORT_NOT_FOUND" ||
            error.code === "PATH_NOT_ALLOWED" ||
            error.code === "UNSAFE_FILE_TYPE")
        ) {
          continue;
        }
        throw error;
      }
    }

    return validIds.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }

  /**
   * Lists valid, non-symlink, single-link revision SHA-256 hashes under
   * `reports/<reportId>/revisions/` in deterministic lexicographical order
   * without reading revision contents. Returns `[]` when a valid report has
   * no `revisions/` directory yet.
   */
  async listRevisionHashes(reportId: string): Promise<readonly string[]> {
    const validId = validateReportId(reportId);
    await this.assertNotDeleted(validId);

    // Ensure the report itself exists before treating missing `revisions/` as empty.
    await resolveContainedFile(
      this.config.workspaceRoot,
      [REPORTS_DIR, validId],
      INVESTIGATION_FILE,
      this.containmentOptions,
    );

    let revisionsDirReal: string;
    try {
      revisionsDirReal = await resolveContainedDirectory(
        this.config.workspaceRoot,
        [REPORTS_DIR, validId, REVISIONS_DIR],
        {
          missingCode: "REPORT_NOT_FOUND",
          ...this.containmentOptions,
        },
      );
    } catch (error: unknown) {
      if (error instanceof WorkspaceError && error.code === "REPORT_NOT_FOUND") {
        return [];
      }
      throw error;
    }

    const fileNames = await listBoundedFileNames(
      revisionsDirReal,
      this.config.maxDirectoryEntries,
      this.deps.readOnlyFs,
    );

    const hashes: string[] = [];
    for (const fileName of fileNames) {
      if (!/^[a-f0-9]{64}\.json$/.test(fileName)) {
        continue;
      }
      const hash = fileName.slice(0, -5);
      try {
        await resolveContainedFile(
          this.config.workspaceRoot,
          [REPORTS_DIR, validId, REVISIONS_DIR],
          fileName,
          this.containmentOptions,
        );
        hashes.push(hash);
      } catch (error: unknown) {
        if (
          error instanceof WorkspaceError &&
          (error.code === "REPORT_NOT_FOUND" ||
            error.code === "PATH_NOT_ALLOWED" ||
            error.code === "UNSAFE_FILE_TYPE")
        ) {
          continue;
        }
        throw error;
      }
    }

    return hashes.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }

  /**
   * Reads `reports/<reportId>/investigation.json` strictly read-only.
   */
  async readInvestigation(reportId: string): Promise<unknown> {
    const validId = validateReportId(reportId);
    await this.assertNotDeleted(validId);

    const verified = await resolveContainedFile(
      this.config.workspaceRoot,
      [REPORTS_DIR, validId],
      INVESTIGATION_FILE,
      this.containmentOptions,
    );

    return readBoundedJsonFile(verified, this.config.maxInvestigationBytes, this.deps.readOnlyFs);
  }

  /**
   * Reads `reports/<reportId>/revisions/<revisionHash>.json` strictly read-only.
   */
  async readRevision(reportId: string, revisionHash: string): Promise<unknown> {
    const validId = validateReportId(reportId);
    const validHash = validateContentHash(revisionHash);
    await this.assertNotDeleted(validId);

    const verified = await resolveContainedFile(
      this.config.workspaceRoot,
      [REPORTS_DIR, validId, REVISIONS_DIR],
      `${validHash}.json`,
      this.containmentOptions,
    );

    return readBoundedJsonFile(verified, this.config.maxRevisionBytes, this.deps.readOnlyFs);
  }

  /**
   * Reads `reports/<reportId>/snapshots/<snapshotHash>.json` strictly read-only.
   */
  async readSnapshot(reportId: string, snapshotHash: string): Promise<unknown> {
    const validId = validateReportId(reportId);
    const validHash = validateContentHash(snapshotHash);
    await this.assertNotDeleted(validId);

    const verified = await resolveContainedFile(
      this.config.workspaceRoot,
      [REPORTS_DIR, validId, SNAPSHOTS_DIR],
      `${validHash}.json`,
      this.containmentOptions,
    );

    return readBoundedJsonFile(verified, this.config.maxSnapshotBytes, this.deps.readOnlyFs);
  }
}

export function createWorkspaceReader(
  input: WorkspaceConfigInput = {},
  runtime: WorkspaceConfigRuntimeOptions = {},
  deps: WorkspaceReaderDependencies = {},
): PhomberWorkspaceReader {
  const config = resolveWorkspaceConfig(input, runtime);
  return new PhomberWorkspaceReader(config, deps);
}
