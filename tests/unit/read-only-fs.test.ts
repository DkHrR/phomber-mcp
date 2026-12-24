import type { BigIntStats } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceError } from "../../src/errors/workspace-error.js";
import type { VerifiedFilePath } from "../../src/workspace/path-containment.js";
import {
  listBoundedDirectoryNames,
  listBoundedFileNames,
  readBoundedJsonFile,
  type ReadOnlyDirEntry,
  type ReadOnlyFileHandle,
  type ReadOnlyFsOps,
} from "../../src/workspace/read-only-fs.js";

function makeStats(overrides: Partial<BigIntStats> = {}): BigIntStats {
  return {
    dev: 1n,
    ino: 42n,
    mode: 0o100600n,
    nlink: 1n,
    uid: 0n,
    gid: 0n,
    rdev: 0n,
    size: 2n,
    blksize: 4096n,
    blocks: 1n,
    atimeMs: 0n,
    mtimeMs: 1000n,
    ctimeMs: 1000n,
    birthtimeMs: 1000n,
    atimeNs: 0n,
    mtimeNs: 1_000_000n,
    ctimeNs: 1_000_000n,
    birthtimeNs: 1_000_000n,
    atime: new Date(0),
    mtime: new Date(1000),
    ctime: new Date(1000),
    birthtime: new Date(1000),
    isFile: () => true,
    isDirectory: () => false,
    isBlockDevice: () => false,
    isCharacterDevice: () => false,
    isSymbolicLink: () => false,
    isFIFO: () => false,
    isSocket: () => false,
    ...overrides,
  };
}

function makeMockHandle(
  payload: Buffer,
  statsSequence: BigIntStats[],
  closeSpy: () => Promise<void>,
  maxBytesPerRead = Number.POSITIVE_INFINITY,
): ReadOnlyFileHandle {
  let offset = 0;
  let statIndex = 0;

  return {
    stat: () => {
      const value = statsSequence[Math.min(statIndex, statsSequence.length - 1)]!;
      statIndex += 1;
      return Promise.resolve(value);
    },
    read: (buffer, destOffset, length) => {
      const remaining = payload.length - offset;
      const bytesRead = Math.min(length, maxBytesPerRead, Math.max(remaining, 0));
      if (bytesRead > 0) {
        payload.copy(buffer, destOffset, offset, offset + bytesRead);
        offset += bytesRead;
      }
      return Promise.resolve({ bytesRead, buffer });
    },
    close: closeSpy,
  };
}

function makeFs(handle: ReadOnlyFileHandle, entries: ReadOnlyDirEntry[] = []): ReadOnlyFsOps {
  return {
    open: () => Promise.resolve(handle),
    opendir: () =>
      Promise.resolve({
        [Symbol.asyncIterator]: () => {
          let index = 0;
          return {
            next: () => {
              if (index >= entries.length) {
                return Promise.resolve({ value: undefined, done: true });
              }
              const value = entries[index]!;
              index += 1;
              return Promise.resolve({ value, done: false });
            },
          };
        },
      }),
  };
}

describe("readBoundedJsonFile", () => {
  describe("hard-link and identity protection", () => {
    it("rejects multiple hard links on pre-open, open, and post-read stats", async () => {
      const payload = Buffer.from('{"ok":true}');
      const closeSpy = vi.fn(() => Promise.resolve());

      const preMulti: VerifiedFilePath = {
        canonicalPath: "/ws/reports/case-1/investigation.json",
        preStat: makeStats({ nlink: 2n, size: BigInt(payload.length) }),
      };
      const openSpy = vi.fn(() =>
        Promise.resolve(makeMockHandle(payload, [makeStats()], closeSpy)),
      );
      await expect(
        readBoundedJsonFile(preMulti, 1024, {
          open: openSpy,
          opendir: () =>
            Promise.resolve({
              [Symbol.asyncIterator]: () => ({
                next: () => Promise.resolve({ value: undefined, done: true }),
              }),
            }),
        }),
      ).rejects.toMatchObject({ code: "UNSAFE_FILE_TYPE" });
      expect(openSpy).not.toHaveBeenCalled();

      const validVerified: VerifiedFilePath = {
        canonicalPath: "/ws/reports/case-1/investigation.json",
        preStat: makeStats({ nlink: 1n, size: BigInt(payload.length) }),
      };
      const openMulti = makeMockHandle(
        payload,
        [makeStats({ nlink: 2n, size: BigInt(payload.length) })],
        closeSpy,
      );
      await expect(
        readBoundedJsonFile(validVerified, 1024, makeFs(openMulti)),
      ).rejects.toMatchObject({ code: "UNSAFE_FILE_TYPE" });
      expect(closeSpy).toHaveBeenCalledTimes(1);

      const postMulti = makeMockHandle(
        payload,
        [
          makeStats({ nlink: 1n, size: BigInt(payload.length), mtimeNs: 100n }),
          makeStats({ nlink: 2n, size: BigInt(payload.length), mtimeNs: 100n }),
        ],
        closeSpy,
      );
      await expect(
        readBoundedJsonFile(validVerified, 1024, makeFs(postMulti)),
      ).rejects.toMatchObject({ code: "FILE_CHANGED" });
      expect(closeSpy).toHaveBeenCalledTimes(2);
    });

    it("always closes the file handle and detects file identity swap before read", async () => {
      const closeSpy = vi.fn(() => Promise.resolve());
      const payload = Buffer.from('{"ok":true}');
      const verified: VerifiedFilePath = {
        canonicalPath: "/ws/reports/case-1/investigation.json",
        preStat: makeStats({ ino: 10n, size: BigInt(payload.length) }),
      };
      const handle = makeMockHandle(
        payload,
        [makeStats({ ino: 99n, size: BigInt(payload.length) })],
        closeSpy,
      );

      await expect(readBoundedJsonFile(verified, 1024, makeFs(handle))).rejects.toMatchObject({
        code: "FILE_CHANGED",
      });
      expect(closeSpy).toHaveBeenCalledTimes(1);
    });

    it("rejects non-regular opened descriptors and closes the handle", async () => {
      const closeSpy = vi.fn(() => Promise.resolve());
      const verified: VerifiedFilePath = {
        canonicalPath: "/ws/reports/case-1/investigation.json",
        preStat: makeStats({ size: 2n }),
      };
      const handle = makeMockHandle(
        Buffer.from("{}"),
        [makeStats({ isFile: () => false })],
        closeSpy,
      );

      await expect(readBoundedJsonFile(verified, 1024, makeFs(handle))).rejects.toMatchObject({
        code: "UNSAFE_FILE_TYPE",
      });
      expect(closeSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe("bounded memory allocation and partial reads", () => {
    it("reads a 41-byte document via 1-byte partial reads using constant bounded allocations", async () => {
      const payload = Buffer.from(JSON.stringify({ message: "synthetic-41-byte-check!!!!" }));
      expect(payload.length).toBe(41);

      const allocSpy = vi.spyOn(Buffer, "alloc");
      const allocUnsafeSpy = vi.spyOn(Buffer, "allocUnsafe");
      const closeSpy = vi.fn(() => Promise.resolve());

      const verified: VerifiedFilePath = {
        canonicalPath: "/ws/reports/case-1/investigation.json",
        preStat: makeStats({ size: BigInt(payload.length) }),
      };
      const handle = makeMockHandle(
        payload,
        [makeStats({ size: BigInt(payload.length) })],
        closeSpy,
        1,
      );

      const parsed = await readBoundedJsonFile(verified, 1024, makeFs(handle));
      expect(parsed).toEqual({ message: "synthetic-41-byte-check!!!!" });
      expect(closeSpy).toHaveBeenCalledTimes(1);

      const allocatedBytes = allocSpy.mock.calls.reduce((sum, call) => sum + Number(call[0]), 0);
      expect(allocSpy).toHaveBeenCalledTimes(2); // 1× 41-byte target + 1× 1-byte EOF probe
      expect(allocUnsafeSpy).toHaveBeenCalledTimes(0);
      expect(allocatedBytes).toBe(42);
    });

    it("handles short reads across chunk boundaries with constant allocations", async () => {
      const payload = Buffer.from(JSON.stringify({ data: "a".repeat(200_000) }));
      const allocSpy = vi.spyOn(Buffer, "alloc");
      const closeSpy = vi.fn(() => Promise.resolve());

      const verified: VerifiedFilePath = {
        canonicalPath: "/ws/reports/case-1/investigation.json",
        preStat: makeStats({ size: BigInt(payload.length) }),
      };
      const handle = makeMockHandle(
        payload,
        [makeStats({ size: BigInt(payload.length) })],
        closeSpy,
        17_000,
      );

      const parsed = (await readBoundedJsonFile(verified, 300_000, makeFs(handle))) as {
        data: string;
      };
      expect(parsed.data.length).toBe(200_000);
      expect(allocSpy).toHaveBeenCalledTimes(2);
      expect(closeSpy).toHaveBeenCalledTimes(1);
    });

    it("accepts a document at the exact configured byte limit", async () => {
      const payload = Buffer.from('{"exact":true}');
      const closeSpy = vi.fn(() => Promise.resolve());
      const verified: VerifiedFilePath = {
        canonicalPath: "/ws/reports/case-1/investigation.json",
        preStat: makeStats({ size: BigInt(payload.length) }),
      };
      const handle = makeMockHandle(
        payload,
        [makeStats({ size: BigInt(payload.length) })],
        closeSpy,
      );

      await expect(readBoundedJsonFile(verified, payload.length, makeFs(handle))).resolves.toEqual({
        exact: true,
      });
      expect(closeSpy).toHaveBeenCalledTimes(1);
    });

    it("detects unexpected EOF before openStat.size without decoding uninitialized memory", async () => {
      const truncatedPayload = Buffer.from('{"ok":');
      const closeSpy = vi.fn(() => Promise.resolve());
      const verified: VerifiedFilePath = {
        canonicalPath: "/ws/reports/case-1/investigation.json",
        preStat: makeStats({ size: 20n }),
      };
      const handle = makeMockHandle(truncatedPayload, [makeStats({ size: 20n })], closeSpy);

      await expect(readBoundedJsonFile(verified, 1024, makeFs(handle))).rejects.toMatchObject({
        code: "FILE_CHANGED",
      });
      expect(closeSpy).toHaveBeenCalledTimes(1);
    });

    it("detects concurrent file growth exceeding maxBytes and growth within maxBytes", async () => {
      const closeSpy = vi.fn(() => Promise.resolve());
      const grownLarge = Buffer.from('{"padding":"' + "a".repeat(200) + '"}');
      const verified: VerifiedFilePath = {
        canonicalPath: "/ws/reports/case-1/investigation.json",
        preStat: makeStats({ size: 10n }),
      };
      const handleLarge = makeMockHandle(
        grownLarge,
        [makeStats({ size: 10n }), makeStats({ size: BigInt(grownLarge.length) })],
        closeSpy,
      );
      await expect(readBoundedJsonFile(verified, 64, makeFs(handleLarge))).rejects.toMatchObject({
        code: "FILE_TOO_LARGE",
      });

      const grownSmall = Buffer.from('{"ok":true,"extra":1}');
      const handleSmall = makeMockHandle(
        grownSmall,
        [makeStats({ size: 10n }), makeStats({ size: BigInt(grownSmall.length) })],
        closeSpy,
      );
      await expect(readBoundedJsonFile(verified, 64, makeFs(handleSmall))).rejects.toMatchObject({
        code: "FILE_CHANGED",
      });
      expect(closeSpy).toHaveBeenCalledTimes(2);
    });

    it("rejects empty files and malformed UTF-8", async () => {
      const closeSpy = vi.fn(() => Promise.resolve());
      const emptyVerified: VerifiedFilePath = {
        canonicalPath: "/ws/reports/case-1/investigation.json",
        preStat: makeStats({ size: 0n }),
      };
      const emptyHandle = makeMockHandle(Buffer.alloc(0), [makeStats({ size: 0n })], closeSpy);
      await expect(
        readBoundedJsonFile(emptyVerified, 1024, makeFs(emptyHandle)),
      ).rejects.toMatchObject({ code: "INVALID_JSON" });

      const badUtf8 = Buffer.from([0x7b, 0xff, 0xfe, 0x7d]);
      const badVerified: VerifiedFilePath = {
        canonicalPath: "/ws/reports/case-1/investigation.json",
        preStat: makeStats({ size: BigInt(badUtf8.length) }),
      };
      const badHandle = makeMockHandle(
        badUtf8,
        [makeStats({ size: BigInt(badUtf8.length) })],
        closeSpy,
      );
      await expect(readBoundedJsonFile(badVerified, 1024, makeFs(badHandle))).rejects.toMatchObject(
        {
          code: "INVALID_ENCODING",
        },
      );
      expect(closeSpy).toHaveBeenCalledTimes(2);
    });

    it("rejects bogus negative or oversized bytesRead values without looping", async () => {
      const closeSpy = vi.fn(() => Promise.resolve());
      const verified: VerifiedFilePath = {
        canonicalPath: "/ws/reports/case-1/investigation.json",
        preStat: makeStats({ size: 10n }),
      };
      const badHandle: ReadOnlyFileHandle = {
        stat: () => Promise.resolve(makeStats({ size: 10n })),
        read: (buffer) => Promise.resolve({ bytesRead: -1, buffer }),
        close: closeSpy,
      };
      await expect(readBoundedJsonFile(verified, 1024, makeFs(badHandle))).rejects.toMatchObject({
        code: "READ_FAILED",
      });
      expect(closeSpy).toHaveBeenCalledTimes(1);
    });

    it("detects modification between open stat and post-read stat", async () => {
      const closeSpy = vi.fn(() => Promise.resolve());
      const payload = Buffer.from('{"ok":true}');
      const verified: VerifiedFilePath = {
        canonicalPath: "/ws/reports/case-1/investigation.json",
        preStat: makeStats({ size: BigInt(payload.length), mtimeNs: 100n }),
      };
      const handle = makeMockHandle(
        payload,
        [
          makeStats({ size: BigInt(payload.length), mtimeNs: 100n }),
          makeStats({ size: BigInt(payload.length), mtimeNs: 200n }),
        ],
        closeSpy,
      );

      await expect(readBoundedJsonFile(verified, 1024, makeFs(handle))).rejects.toMatchObject({
        code: "FILE_CHANGED",
      });
      expect(closeSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe("handle cleanup error handling", () => {
    it("preserves original WorkspaceError when handle.close() also rejects with raw OS error", async () => {
      const badUtf8 = Buffer.from([0x7b, 0xff, 0xfe, 0x7d]);
      const closeSpy = vi.fn(() => Promise.reject(new Error("EBADF: /secret/host/path.json")));
      const verified: VerifiedFilePath = {
        canonicalPath: "/ws/reports/case-1/investigation.json",
        preStat: makeStats({ size: BigInt(badUtf8.length) }),
      };
      const handle = makeMockHandle(
        badUtf8,
        [makeStats({ size: BigInt(badUtf8.length) })],
        closeSpy,
      );

      await expect(readBoundedJsonFile(verified, 1024, makeFs(handle))).rejects.toSatisfy(
        (error: unknown) => {
          return (
            error instanceof WorkspaceError &&
            error.code === "INVALID_ENCODING" &&
            !error.message.includes("/secret/host") &&
            !error.message.includes("EBADF")
          );
        },
      );
      expect(closeSpy).toHaveBeenCalledTimes(1);
    });

    it("converts a standalone handle.close() rejection into a sanitized WorkspaceError", async () => {
      const payload = Buffer.from('{"ok":true}');
      const closeSpy = vi.fn(() => Promise.reject(new Error("EIO: /secret/host/path.json")));
      const verified: VerifiedFilePath = {
        canonicalPath: "/ws/reports/case-1/investigation.json",
        preStat: makeStats({ size: BigInt(payload.length) }),
      };
      const handle = makeMockHandle(
        payload,
        [makeStats({ size: BigInt(payload.length) })],
        closeSpy,
      );

      await expect(readBoundedJsonFile(verified, 1024, makeFs(handle))).rejects.toSatisfy(
        (error: unknown) => {
          return (
            error instanceof WorkspaceError &&
            error.code === "READ_FAILED" &&
            error.message === "Failed to close workspace file handle." &&
            !error.message.includes("/secret/host") &&
            !error.message.includes("EIO")
          );
        },
      );
      expect(closeSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe("error mapping and bounds", () => {
    it("maps open errors (ENOENT, EACCES, ELOOP, EISDIR, EIO) safely", async () => {
      const verified: VerifiedFilePath = {
        canonicalPath: "/ws/reports/case-1/investigation.json",
        preStat: makeStats({ size: 2n }),
      };

      const cases: Array<[string, string]> = [
        ["ENOENT", "REPORT_NOT_FOUND"],
        ["EACCES", "PERMISSION_DENIED"],
        ["ELOOP", "PATH_NOT_ALLOWED"],
        ["EISDIR", "UNSAFE_FILE_TYPE"],
        ["EIO", "READ_FAILED"],
      ];

      for (const [errno, expectedCode] of cases) {
        const fs: ReadOnlyFsOps = {
          open: () => Promise.reject(Object.assign(new Error("raw os path"), { code: errno })),
          opendir: () =>
            Promise.resolve({
              [Symbol.asyncIterator]: () => ({
                next: () => Promise.resolve({ value: undefined, done: true }),
              }),
            }),
        };
        await expect(readBoundedJsonFile(verified, 1024, fs)).rejects.toMatchObject({
          code: expectedCode,
        });
      }
    });

    it("maps handle stat/read errors and opendir read errors cleanly", async () => {
      const closeSpy = vi.fn(() => Promise.resolve());
      const verified: VerifiedFilePath = {
        canonicalPath: "/ws/reports/case-1/investigation.json",
        preStat: makeStats({ size: 2n }),
      };

      const statDeniedHandle: ReadOnlyFileHandle = {
        stat: () => Promise.reject(Object.assign(new Error("raw"), { code: "EACCES" })),
        read: () => Promise.reject(new Error("unused")),
        close: closeSpy,
      };
      await expect(
        readBoundedJsonFile(verified, 1024, makeFs(statDeniedHandle)),
      ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

      const readErrHandle: ReadOnlyFileHandle = {
        stat: () => Promise.resolve(makeStats({ size: 2n })),
        read: () => Promise.reject(Object.assign(new Error("raw"), { code: "EIO" })),
        close: closeSpy,
      };
      await expect(
        readBoundedJsonFile(verified, 1024, makeFs(readErrHandle)),
      ).rejects.toMatchObject({ code: "READ_FAILED" });

      const postStatErrHandle = makeMockHandle(
        Buffer.from("{}"),
        [makeStats({ size: 2n })],
        closeSpy,
      );
      let statCalls = 0;
      const flakyPostStatHandle: ReadOnlyFileHandle = {
        ...postStatErrHandle,
        stat: () => {
          statCalls += 1;
          if (statCalls === 2) {
            return Promise.reject(Object.assign(new Error("raw"), { code: "EIO" }));
          }
          return Promise.resolve(makeStats({ size: 2n }));
        },
      };
      await expect(
        readBoundedJsonFile(verified, 1024, makeFs(flakyPostStatHandle)),
      ).rejects.toMatchObject({ code: "READ_FAILED" });

      const throwingDirFs: ReadOnlyFsOps = {
        open: () => Promise.reject(new Error("unused")),
        opendir: () =>
          Promise.resolve({
            [Symbol.asyncIterator]: () => ({
              next: () => Promise.reject(Object.assign(new Error("raw"), { code: "EIO" })),
            }),
          }),
      };
      await expect(
        listBoundedDirectoryNames("/ws/reports", 10, throwingDirFs),
      ).rejects.toMatchObject({ code: "READ_FAILED" });

      expect(closeSpy).toHaveBeenCalledTimes(3);
    });

    it("rejects invalid maxBytes values", async () => {
      const closeSpy = vi.fn(() => Promise.resolve());
      const verified: VerifiedFilePath = {
        canonicalPath: "/ws/reports/case-1/investigation.json",
        preStat: makeStats({ size: 2n }),
      };
      const handle = makeMockHandle(Buffer.from("{}"), [makeStats({ size: 2n })], closeSpy);

      await expect(readBoundedJsonFile(verified, 0, makeFs(handle))).rejects.toMatchObject({
        code: "INVALID_CONFIGURATION",
      });
    });
  });
});

describe("listBoundedDirectoryNames and listBoundedFileNames", () => {
  it("skips symlinks and non-matching entry types and enforces enumeration cap", async () => {
    const dummyHandle = makeMockHandle(Buffer.alloc(0), [makeStats()], () => Promise.resolve());
    const entries: ReadOnlyDirEntry[] = [
      { name: "dir-a", isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false },
      { name: "link-b", isDirectory: () => true, isFile: () => false, isSymbolicLink: () => true },
      { name: "file-c", isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false },
      { name: "dir-d", isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false },
    ];

    const names = await listBoundedDirectoryNames("/ws/reports", 10, makeFs(dummyHandle, entries));
    expect(names).toEqual(["dir-a", "dir-d"]);

    const files = await listBoundedFileNames("/ws/revisions", 10, makeFs(dummyHandle, entries));
    expect(files).toEqual(["file-c"]);

    await expect(
      listBoundedDirectoryNames("/ws/reports", 2, makeFs(dummyHandle, entries)),
    ).rejects.toMatchObject({ code: "FILE_TOO_LARGE" });

    await expect(
      listBoundedDirectoryNames("/ws/reports", 0, makeFs(dummyHandle, entries)),
    ).rejects.toMatchObject({ code: "INVALID_CONFIGURATION" });
  });
});
