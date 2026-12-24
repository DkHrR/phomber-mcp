import { constants as fsConstants } from "node:fs";
import type { BigIntStats } from "node:fs";
import { open, opendir } from "node:fs/promises";
import { WorkspaceError } from "../errors/workspace-error.js";
import type { VerifiedFilePath } from "./path-containment.js";

/**
 * Strictly read-only open flags.
 * - O_RDONLY: read-only descriptor (never creates or truncates).
 * - O_NOFOLLOW (POSIX): fail with ELOOP if the leaf becomes a symlink between lstat and open.
 * - O_NONBLOCK (POSIX): avoid blocking forever if a leaf is swapped with a FIFO/pipe.
 * On Windows, O_NOFOLLOW and O_NONBLOCK are undefined and omitted cleanly.
 */
export const READ_ONLY_OPEN_FLAGS =
  fsConstants.O_RDONLY |
  (typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0) |
  (typeof fsConstants.O_NONBLOCK === "number" ? fsConstants.O_NONBLOCK : 0);

const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export interface ReadOnlyFileHandle {
  stat(options: { bigint: true }): Promise<BigIntStats>;
  read(
    buffer: Buffer,
    offset: number,
    length: number,
    position: number | null,
  ): Promise<{ bytesRead: number; buffer: Buffer }>;
  close(): Promise<void>;
}

export interface ReadOnlyDirEntry {
  readonly name: string;
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
}

export interface ReadOnlyFsOps {
  open(filePath: string, flags: number): Promise<ReadOnlyFileHandle>;
  opendir(dirPath: string): Promise<AsyncIterable<ReadOnlyDirEntry>>;
}

const DEFAULT_READ_ONLY_FS: ReadOnlyFsOps = {
  open: (filePath, flags) => open(filePath, flags),
  opendir: (dirPath) => opendir(dirPath),
};

function mapOpenError(error: unknown): never {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === "ENOENT" || code === "ENOTDIR") {
    throw new WorkspaceError("REPORT_NOT_FOUND", "Requested report resource was not found.");
  }
  if (code === "EACCES" || code === "EPERM") {
    throw new WorkspaceError("PERMISSION_DENIED", "Permission denied while reading workspace.");
  }
  if (code === "ELOOP") {
    throw new WorkspaceError("PATH_NOT_ALLOWED", "Symbolic link traversal is not allowed.");
  }
  if (code === "EISDIR") {
    throw new WorkspaceError("UNSAFE_FILE_TYPE", "Target workspace entry is not a regular file.");
  }
  throw new WorkspaceError("READ_FAILED", "Failed to open workspace file.");
}

function mapReadError(error: unknown): never {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === "EACCES" || code === "EPERM") {
    throw new WorkspaceError("PERMISSION_DENIED", "Permission denied while reading workspace.");
  }
  throw new WorkspaceError("READ_FAILED", "Failed to read workspace file.");
}

function isSameFileIdentity(before: BigIntStats, after: BigIntStats): boolean {
  return before.dev === after.dev && before.ino === after.ino;
}

async function statHandle(handle: ReadOnlyFileHandle): Promise<BigIntStats> {
  try {
    return await handle.stat({ bigint: true });
  } catch (error: unknown) {
    mapReadError(error);
  }
}

async function readIntoBuffer(
  handle: ReadOnlyFileHandle,
  buffer: Buffer,
  offset: number,
  length: number,
): Promise<number> {
  let result: { bytesRead: number; buffer: Buffer };
  try {
    result = await handle.read(buffer, offset, length, null);
  } catch (error: unknown) {
    mapReadError(error);
  }

  if (
    !Number.isSafeInteger(result.bytesRead) ||
    result.bytesRead < 0 ||
    result.bytesRead > length
  ) {
    throw new WorkspaceError("READ_FAILED", "Unexpected read length from workspace file.");
  }

  return result.bytesRead;
}

function assertStableStats(openStat: BigIntStats, postStat: BigIntStats, bytesRead: number): void {
  if (
    !isSameFileIdentity(openStat, postStat) ||
    openStat.size !== postStat.size ||
    openStat.mtimeNs !== postStat.mtimeNs ||
    openStat.nlink !== postStat.nlink ||
    BigInt(bytesRead) !== openStat.size
  ) {
    throw new WorkspaceError("FILE_CHANGED", "File changed while being read; retry the operation.");
  }
  if (postStat.nlink !== 1n) {
    throw new WorkspaceError(
      "UNSAFE_FILE_TYPE",
      "Workspace file must not have multiple hard links.",
    );
  }
}

/**
 * Reads a pre-validated regular file strictly read-only, enforcing:
 * - Single hard-link count (`nlink === 1n`) on pre-open, open, and post-read stats.
 * - Regular-file type and `dev`/`ino` continuity on the opened handle.
 * - Strict configured byte limits before and during reading using a single
 *   bounded buffer allocation (plus a 1-byte EOF growth probe).
 * - Strict UTF-8 validation (fatal, ignoreBOM) and JSON parsing as `unknown`.
 * - Single close attempt whose failure never masks an existing read error and
 *   never exposes raw OS errors, paths, or contents.
 */
export async function readBoundedJsonFile(
  verified: VerifiedFilePath,
  maxBytes: number,
  fs: ReadOnlyFsOps = DEFAULT_READ_ONLY_FS,
): Promise<unknown> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new WorkspaceError(
      "INVALID_CONFIGURATION",
      "File byte limit must be a positive integer.",
    );
  }

  if (verified.preStat.nlink !== 1n) {
    throw new WorkspaceError(
      "UNSAFE_FILE_TYPE",
      "Workspace file must not have multiple hard links.",
    );
  }

  if (verified.preStat.size > BigInt(maxBytes)) {
    throw new WorkspaceError(
      "FILE_TOO_LARGE",
      "Workspace file exceeds the configured maximum size.",
    );
  }

  let handle: ReadOnlyFileHandle;
  try {
    handle = await fs.open(verified.canonicalPath, READ_ONLY_OPEN_FLAGS);
  } catch (error: unknown) {
    mapOpenError(error);
  }

  let rawText = "";
  let hasReadError = false;
  let readError: unknown = undefined;

  try {
    const openStat = await statHandle(handle);

    if (!openStat.isFile()) {
      throw new WorkspaceError(
        "UNSAFE_FILE_TYPE",
        "Opened workspace descriptor is not a regular file.",
      );
    }

    if (openStat.nlink !== 1n) {
      throw new WorkspaceError(
        "UNSAFE_FILE_TYPE",
        "Opened workspace file must not have multiple hard links.",
      );
    }

    if (!isSameFileIdentity(verified.preStat, openStat)) {
      throw new WorkspaceError("FILE_CHANGED", "File changed before it could be read.");
    }

    if (openStat.size < 0n || openStat.size > BigInt(maxBytes)) {
      throw new WorkspaceError(
        "FILE_TOO_LARGE",
        "Workspace file exceeds the configured maximum size.",
      );
    }

    const expectedSize = Number(openStat.size);
    const targetBuffer = expectedSize > 0 ? Buffer.alloc(expectedSize) : undefined;
    let totalBytes = 0;

    if (targetBuffer !== undefined) {
      while (totalBytes < expectedSize) {
        const remaining = expectedSize - totalBytes;
        const bytesRead = await readIntoBuffer(handle, targetBuffer, totalBytes, remaining);
        if (bytesRead === 0) {
          // Unexpected EOF before openStat.size indicates concurrent truncation.
          throw new WorkspaceError(
            "FILE_CHANGED",
            "File changed while being read; retry the operation.",
          );
        }
        totalBytes += bytesRead;
      }
    }

    // Probe exactly 1 byte past openStat.size to detect concurrent file growth.
    const probeBuffer = Buffer.alloc(1);
    const probeBytes = await readIntoBuffer(handle, probeBuffer, 0, 1);

    const postStat = await statHandle(handle);

    if (probeBytes > 0) {
      if (totalBytes + probeBytes > maxBytes || postStat.size > BigInt(maxBytes)) {
        throw new WorkspaceError(
          "FILE_TOO_LARGE",
          "Workspace file exceeded the configured maximum size while reading.",
        );
      }
      throw new WorkspaceError(
        "FILE_CHANGED",
        "File changed while being read; retry the operation.",
      );
    }

    assertStableStats(openStat, postStat, totalBytes);

    if (targetBuffer === undefined || totalBytes === 0) {
      throw new WorkspaceError("INVALID_JSON", "Workspace JSON file is empty.");
    }

    try {
      rawText = UTF8_DECODER.decode(targetBuffer);
    } catch {
      throw new WorkspaceError("INVALID_ENCODING", "Workspace file is not valid UTF-8.");
    }
  } catch (error: unknown) {
    hasReadError = true;
    readError = error;
  }

  let hasCloseError = false;
  try {
    await handle.close();
  } catch {
    hasCloseError = true;
  }

  if (hasReadError) {
    throw readError;
  }
  if (hasCloseError) {
    throw new WorkspaceError("READ_FAILED", "Failed to close workspace file handle.");
  }

  try {
    return JSON.parse(rawText) as unknown;
  } catch {
    throw new WorkspaceError("INVALID_JSON", "Workspace file contains malformed JSON.");
  }
}

async function listBoundedEntries(
  dirPath: string,
  maxEntries: number,
  predicate: (entry: ReadOnlyDirEntry) => boolean,
  fs: ReadOnlyFsOps = DEFAULT_READ_ONLY_FS,
): Promise<readonly string[]> {
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
    throw new WorkspaceError(
      "INVALID_CONFIGURATION",
      "Directory enumeration limit must be a positive integer.",
    );
  }

  let dirStream: AsyncIterable<ReadOnlyDirEntry>;
  try {
    dirStream = await fs.opendir(dirPath);
  } catch (error: unknown) {
    mapOpenError(error);
  }

  const names: string[] = [];
  let seen = 0;

  try {
    for await (const entry of dirStream) {
      seen += 1;
      if (seen > maxEntries) {
        throw new WorkspaceError(
          "FILE_TOO_LARGE",
          "Workspace directory exceeds the configured enumeration limit.",
        );
      }
      if (entry.isSymbolicLink() || !predicate(entry)) {
        continue;
      }
      names.push(entry.name);
    }
  } catch (error: unknown) {
    if (error instanceof WorkspaceError) {
      throw error;
    }
    mapReadError(error);
  }

  return names;
}

/**
 * Lists directory entry names with a hard upper bound using streaming `opendir`
 * iteration (never recursively crawls and never buffers unbounded entries).
 */
export async function listBoundedDirectoryNames(
  dirPath: string,
  maxEntries: number,
  fs: ReadOnlyFsOps = DEFAULT_READ_ONLY_FS,
): Promise<readonly string[]> {
  return listBoundedEntries(dirPath, maxEntries, (entry) => entry.isDirectory(), fs);
}

/**
 * Lists regular (non-symlink) file names inside a pre-validated directory with
 * a hard upper bound using streaming `opendir` iteration.
 */
export async function listBoundedFileNames(
  dirPath: string,
  maxEntries: number,
  fs: ReadOnlyFsOps = DEFAULT_READ_ONLY_FS,
): Promise<readonly string[]> {
  return listBoundedEntries(dirPath, maxEntries, (entry) => entry.isFile(), fs);
}
