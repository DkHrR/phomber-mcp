import type { BigIntStats } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { WorkspaceError } from "../errors/workspace-error.js";

/**
 * Upstream PH0MBER Gen2 identifier rules verified at commit 94ffbeb72d2efaefc476fe7f13d167f981d26a1b:
 * - Report ID: src/workspace/index.ts:23 & schemas/investigation.schema.json:27
 * - Revision / Snapshot SHA-256 hash: src/workspace/index.ts:150,191,308
 */
export const REPORT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{5,100}$/;
export const CONTENT_HASH_PATTERN = /^[a-f0-9]{64}$/;

export const REPORTS_DIR = "reports";
export const DELETED_DIR = "deleted";
export const REVISIONS_DIR = "revisions";
export const SNAPSHOTS_DIR = "snapshots";
export const INVESTIGATION_FILE = "investigation.json";

export interface ContainmentFs {
  lstat(targetPath: string, options: { bigint: true }): Promise<BigIntStats>;
  realpath(targetPath: string): Promise<string>;
}

export const DEFAULT_CONTAINMENT_FS: ContainmentFs = {
  lstat: (targetPath, options) => lstat(targetPath, options),
  realpath: (targetPath) => realpath(targetPath),
};

export interface VerifiedFilePath {
  readonly canonicalPath: string;
  readonly preStat: BigIntStats;
}

function getPathApi(platform: NodeJS.Platform): path.PlatformPath {
  return platform === "win32" ? path.win32 : path.posix;
}

function normalizeForComparison(target: string, platform: NodeJS.Platform): string {
  const pathApi = getPathApi(platform);
  const resolved = pathApi.resolve(target);
  return platform === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * Returns true if `candidate` is strictly inside `base` (never equal to `base`).
 * Uses segment-aware path.relative() checks to avoid prefix collisions such as
 * `/tmp/ws` matching `/tmp/ws-evil/file.json` or `..hidden`.
 */
export function isStrictlyWithinDirectory(
  baseDir: string,
  candidatePath: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const pathApi = getPathApi(platform);
  const normalizedBase = normalizeForComparison(baseDir, platform);
  const normalizedCandidate = normalizeForComparison(candidatePath, platform);
  const relative = pathApi.relative(normalizedBase, normalizedCandidate);
  if (relative === "" || relative === "." || pathApi.isAbsolute(relative)) {
    return false;
  }
  const firstSegment = relative.split(pathApi.sep)[0];
  return firstSegment !== "..";
}

function isExactCanonicalPath(
  expectedParentReal: string,
  segment: string,
  actualReal: string,
  platform: NodeJS.Platform,
): boolean {
  const pathApi = getPathApi(platform);
  const expected = normalizeForComparison(pathApi.join(expectedParentReal, segment), platform);
  const actual = normalizeForComparison(actualReal, platform);
  return expected === actual;
}

function containsDisallowedPathSyntax(raw: string): boolean {
  if (raw.includes("\0")) {
    return true;
  }
  // Reject POSIX and Windows separators, traversal tokens, drive/ADS colons, and encoded dots.
  if (raw.includes("/") || raw.includes("\\") || raw.includes(":")) {
    return true;
  }
  if (raw.includes("..")) {
    return true;
  }
  if (/%2e|%2f|%5c/i.test(raw)) {
    return true;
  }
  return false;
}

export function validateReportId(reportId: string): string {
  if (typeof reportId !== "string" || reportId.length === 0) {
    throw new WorkspaceError("INVALID_REPORT_ID", "Report identifier must be a non-empty string.");
  }
  if (containsDisallowedPathSyntax(reportId) || reportId === ".") {
    throw new WorkspaceError(
      "PATH_NOT_ALLOWED",
      "Report identifier contains disallowed path syntax.",
    );
  }
  if (!REPORT_ID_PATTERN.test(reportId)) {
    throw new WorkspaceError("INVALID_REPORT_ID", "Report identifier does not match valid format.");
  }
  return reportId;
}

export function validateContentHash(hash: string): string {
  if (typeof hash !== "string" || hash.length === 0) {
    throw new WorkspaceError("INVALID_CONTENT_HASH", "Content hash must be a non-empty string.");
  }
  if (containsDisallowedPathSyntax(hash) || hash === ".") {
    throw new WorkspaceError("PATH_NOT_ALLOWED", "Content hash contains disallowed path syntax.");
  }
  if (!CONTENT_HASH_PATTERN.test(hash)) {
    throw new WorkspaceError(
      "INVALID_CONTENT_HASH",
      "Content hash must be a 64-character lowercase SHA-256 hex string.",
    );
  }
  return hash;
}

function mapFsError(
  error: unknown,
  missingCode: "WORKSPACE_NOT_FOUND" | "REPORT_NOT_FOUND",
): never {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === "ENOENT" || code === "ENOTDIR") {
    throw new WorkspaceError(
      missingCode,
      missingCode === "WORKSPACE_NOT_FOUND"
        ? "Configured PH0MBER workspace directory was not found."
        : "Requested report resource was not found.",
    );
  }
  if (code === "EACCES" || code === "EPERM") {
    throw new WorkspaceError("PERMISSION_DENIED", "Permission denied while accessing workspace.");
  }
  if (code === "ELOOP") {
    throw new WorkspaceError("PATH_NOT_ALLOWED", "Symbolic link traversal is not allowed.");
  }
  throw new WorkspaceError("READ_FAILED", "Failed to validate workspace path.");
}

function assertSafeSingleSegment(segment: string): void {
  if (segment.length === 0 || segment === "." || containsDisallowedPathSyntax(segment)) {
    throw new WorkspaceError("PATH_NOT_ALLOWED", "Workspace path segment is not allowed.");
  }
}

/**
 * Validates the configured workspace root without rejecting legitimate OS-level
 * parent symlinks (e.g., macOS /var -> /private/var), while rejecting a root
 * that is itself a symlink or Windows junction.
 */
export async function verifyWorkspaceRoot(
  workspaceRoot: string,
  fs: ContainmentFs = DEFAULT_CONTAINMENT_FS,
): Promise<string> {
  let rootStat: BigIntStats;
  try {
    rootStat = await fs.lstat(workspaceRoot, { bigint: true });
  } catch (error: unknown) {
    mapFsError(error, "WORKSPACE_NOT_FOUND");
  }

  if (rootStat.isSymbolicLink()) {
    throw new WorkspaceError("PATH_NOT_ALLOWED", "Workspace root must not be a symbolic link.");
  }
  if (!rootStat.isDirectory()) {
    throw new WorkspaceError("UNSAFE_FILE_TYPE", "Workspace root must be a regular directory.");
  }

  try {
    return await fs.realpath(workspaceRoot);
  } catch (error: unknown) {
    mapFsError(error, "WORKSPACE_NOT_FOUND");
  }
}

export async function verifyIntermediateDirectory(
  parentReal: string,
  segment: string,
  missingCode: "WORKSPACE_NOT_FOUND" | "REPORT_NOT_FOUND",
  platform: NodeJS.Platform,
  fs: ContainmentFs,
): Promise<string> {
  assertSafeSingleSegment(segment);
  const pathApi = getPathApi(platform);
  const candidate = pathApi.join(parentReal, segment);

  let stat: BigIntStats;
  try {
    stat = await fs.lstat(candidate, { bigint: true });
  } catch (error: unknown) {
    mapFsError(error, missingCode);
  }

  if (stat.isSymbolicLink()) {
    throw new WorkspaceError(
      "PATH_NOT_ALLOWED",
      "Symbolic links and junctions are not allowed inside the workspace.",
    );
  }
  if (!stat.isDirectory()) {
    throw new WorkspaceError("UNSAFE_FILE_TYPE", "Expected a regular directory inside workspace.");
  }

  let actualReal: string;
  try {
    actualReal = await fs.realpath(candidate);
  } catch (error: unknown) {
    mapFsError(error, missingCode);
  }

  if (
    !isStrictlyWithinDirectory(parentReal, actualReal, platform) ||
    !isExactCanonicalPath(parentReal, segment, actualReal, platform)
  ) {
    throw new WorkspaceError("PATH_NOT_ALLOWED", "Resolved directory escaped workspace boundary.");
  }

  return actualReal;
}

/**
 * Resolves and verifies a strictly allowlisted directory relative to the
 * configured workspace root, validating every intermediate path component.
 */
export async function resolveContainedDirectory(
  workspaceRoot: string,
  segments: readonly string[],
  options: {
    readonly missingCode?: "WORKSPACE_NOT_FOUND" | "REPORT_NOT_FOUND";
    readonly platform?: NodeJS.Platform;
    readonly fs?: ContainmentFs;
  } = {},
): Promise<string> {
  const platform = options.platform ?? process.platform;
  const fs = options.fs ?? DEFAULT_CONTAINMENT_FS;
  const missingCode = options.missingCode ?? "REPORT_NOT_FOUND";

  const workspaceReal = await verifyWorkspaceRoot(workspaceRoot, fs);
  let currentReal = workspaceReal;

  for (const segment of segments) {
    currentReal = await verifyIntermediateDirectory(
      currentReal,
      segment,
      missingCode,
      platform,
      fs,
    );
  }

  return currentReal;
}

export async function verifyContainedLeafFile(
  parentReal: string,
  fileName: string,
  platform: NodeJS.Platform = process.platform,
  fs: ContainmentFs = DEFAULT_CONTAINMENT_FS,
): Promise<VerifiedFilePath> {
  const pathApi = getPathApi(platform);
  assertSafeSingleSegment(fileName);
  const candidate = pathApi.join(parentReal, fileName);

  let preStat: BigIntStats;
  try {
    preStat = await fs.lstat(candidate, { bigint: true });
  } catch (error: unknown) {
    mapFsError(error, "REPORT_NOT_FOUND");
  }

  if (preStat.isSymbolicLink()) {
    throw new WorkspaceError(
      "PATH_NOT_ALLOWED",
      "Symbolic links and junctions are not allowed for workspace files.",
    );
  }
  if (!preStat.isFile()) {
    throw new WorkspaceError("UNSAFE_FILE_TYPE", "Target workspace entry is not a regular file.");
  }
  // Conservative single-link policy for regular files only (never directories):
  // rejects hard-linked aliases that could point to content outside the workspace.
  if (preStat.nlink !== 1n) {
    throw new WorkspaceError(
      "UNSAFE_FILE_TYPE",
      "Workspace file must not have multiple hard links.",
    );
  }

  let actualReal: string;
  try {
    actualReal = await fs.realpath(candidate);
  } catch (error: unknown) {
    mapFsError(error, "REPORT_NOT_FOUND");
  }

  if (
    !isStrictlyWithinDirectory(parentReal, actualReal, platform) ||
    !isExactCanonicalPath(parentReal, fileName, actualReal, platform)
  ) {
    throw new WorkspaceError("PATH_NOT_ALLOWED", "Resolved file escaped workspace boundary.");
  }

  return { canonicalPath: actualReal, preStat };
}

/**
 * Resolves and verifies a strictly allowlisted regular file relative to the
 * configured workspace root, validating every intermediate directory and the
 * leaf file against symlinks, Windows junctions, non-regular files, and
 * canonical path escapes.
 */
export async function resolveContainedFile(
  workspaceRoot: string,
  directorySegments: readonly string[],
  fileName: string,
  options: {
    readonly platform?: NodeJS.Platform;
    readonly fs?: ContainmentFs;
  } = {},
): Promise<VerifiedFilePath> {
  const platform = options.platform ?? process.platform;
  const fs = options.fs ?? DEFAULT_CONTAINMENT_FS;

  assertSafeSingleSegment(fileName);
  const parentReal = await resolveContainedDirectory(workspaceRoot, directorySegments, {
    missingCode: "REPORT_NOT_FOUND",
    platform,
    fs,
  });
  return verifyContainedLeafFile(parentReal, fileName, platform, fs);
}

export async function isReportMarkedDeletedInDir(
  deletedDirReal: string,
  validId: string,
  platform: NodeJS.Platform = process.platform,
  fs: ContainmentFs = DEFAULT_CONTAINMENT_FS,
): Promise<boolean> {
  const pathApi = getPathApi(platform);
  const markerPath = pathApi.join(deletedDirReal, `${validId}.json`);
  try {
    await fs.lstat(markerPath, { bigint: true });
    // Treat any entry matching `<id>.json` (including a symlink) as a deletion marker
    // without following or reading it.
    return true;
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return false;
    }
    if (code === "EACCES" || code === "EPERM") {
      throw new WorkspaceError(
        "PERMISSION_DENIED",
        "Permission denied while checking deletion markers.",
      );
    }
    throw new WorkspaceError("READ_FAILED", "Failed to inspect deletion marker state.");
  }
}

/**
 * Checks whether a path exists as a deleted-report marker without reading its
 * contents. Rejects symlinks on the `deleted/` directory itself.
 */
export async function isReportMarkedDeleted(
  workspaceRoot: string,
  reportId: string,
  options: {
    readonly platform?: NodeJS.Platform;
    readonly fs?: ContainmentFs;
  } = {},
): Promise<boolean> {
  const validId = validateReportId(reportId);
  const platform = options.platform ?? process.platform;
  const fs = options.fs ?? DEFAULT_CONTAINMENT_FS;

  let deletedDirReal: string;
  try {
    deletedDirReal = await resolveContainedDirectory(workspaceRoot, [DELETED_DIR], {
      missingCode: "REPORT_NOT_FOUND",
      platform,
      fs,
    });
  } catch (error: unknown) {
    if (error instanceof WorkspaceError && error.code === "REPORT_NOT_FOUND") {
      return false;
    }
    throw error;
  }

  return isReportMarkedDeletedInDir(deletedDirReal, validId, platform, fs);
}
