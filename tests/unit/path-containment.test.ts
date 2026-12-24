import type { BigIntStats } from "node:fs";
import { describe, expect, it } from "vitest";
import { WorkspaceError } from "../../src/errors/workspace-error.js";
import {
  isReportMarkedDeleted,
  isStrictlyWithinDirectory,
  resolveContainedDirectory,
  resolveContainedFile,
  validateContentHash,
  validateReportId,
  verifyWorkspaceRoot,
  type ContainmentFs,
} from "../../src/workspace/path-containment.js";

function makeStats(overrides: Partial<BigIntStats> = {}): BigIntStats {
  return {
    dev: 1n,
    ino: 10n,
    mode: 0o100600n,
    nlink: 1n,
    uid: 0n,
    gid: 0n,
    rdev: 0n,
    size: 128n,
    blksize: 4096n,
    blocks: 1n,
    atimeMs: 0n,
    mtimeMs: 0n,
    ctimeMs: 0n,
    birthtimeMs: 0n,
    atimeNs: 0n,
    mtimeNs: 0n,
    ctimeNs: 0n,
    birthtimeNs: 0n,
    atime: new Date(0),
    mtime: new Date(0),
    ctime: new Date(0),
    birthtime: new Date(0),
    isFile: () => false,
    isDirectory: () => false,
    isBlockDevice: () => false,
    isCharacterDevice: () => false,
    isSymbolicLink: () => false,
    isFIFO: () => false,
    isSocket: () => false,
    ...overrides,
  };
}

describe("isStrictlyWithinDirectory", () => {
  it("accepts descendants and rejects equal or prefix-colliding paths on POSIX", () => {
    expect(isStrictlyWithinDirectory("/tmp/ws", "/tmp/ws/reports", "linux")).toBe(true);
    expect(isStrictlyWithinDirectory("/tmp/ws", "/tmp/ws/..hidden", "linux")).toBe(true);
    expect(isStrictlyWithinDirectory("/tmp/ws", "/tmp/ws", "linux")).toBe(false);
    expect(isStrictlyWithinDirectory("/tmp/ws", "/tmp/ws-evil/file.json", "linux")).toBe(false);
    expect(isStrictlyWithinDirectory("/tmp/ws", "/etc/passwd", "linux")).toBe(false);
  });

  it("handles drive casing and cross-drive escapes on Windows", () => {
    expect(
      isStrictlyWithinDirectory("C:\\Temp\\ws", "c:\\temp\\ws\\reports\\case-01", "win32"),
    ).toBe(true);
    expect(isStrictlyWithinDirectory("C:\\Temp\\ws", "C:\\Temp\\ws-evil\\x.json", "win32")).toBe(
      false,
    );
    expect(isStrictlyWithinDirectory("C:\\Temp\\ws", "D:\\Temp\\ws\\reports", "win32")).toBe(false);
    expect(isStrictlyWithinDirectory("C:\\Temp\\ws", "C:\\Temp\\ws", "win32")).toBe(false);
  });
});

describe("validateReportId", () => {
  it("accepts valid upstream report IDs", () => {
    expect(validateReportId("avery-example-00000000-0000-4000-8000-000000000001")).toBe(
      "avery-example-00000000-0000-4000-8000-000000000001",
    );
    expect(validateReportId("abcdef")).toBe("abcdef");
  });

  it("rejects traversal, separators, null bytes, drive/UNC/ADS syntax", () => {
    const disallowed = [
      "../secret",
      "..\\secret",
      "a/b",
      "a\\b",
      "report\0id",
      "C:report",
      "report:stream",
      "\\\\server\\share\\file",
      "%2e%2e",
      ".",
      "..",
      "a..b",
    ];
    for (const candidate of disallowed) {
      expect(() => validateReportId(candidate)).toThrowError(
        expect.objectContaining({ code: "PATH_NOT_ALLOWED" }),
      );
    }
  });

  it("rejects malformed identifiers with INVALID_REPORT_ID", () => {
    const invalid = ["", "short", "-starts-with-dash", "UPPERCASE-ID", "has_underscore"];
    for (const candidate of invalid) {
      expect(() => validateReportId(candidate)).toThrowError(
        expect.objectContaining({ code: "INVALID_REPORT_ID" }),
      );
    }
  });
});

describe("validateContentHash", () => {
  it("accepts 64-char lowercase hex SHA-256 hashes", () => {
    const valid = "0123456789abcdef".repeat(4);
    expect(validateContentHash(valid)).toBe(valid);
  });

  it("rejects path syntax and malformed hashes", () => {
    expect(() => validateContentHash("../" + "a".repeat(61))).toThrowError(
      expect.objectContaining({ code: "PATH_NOT_ALLOWED" }),
    );
    expect(() => validateContentHash("a".repeat(63) + ":ads")).toThrowError(
      expect.objectContaining({ code: "PATH_NOT_ALLOWED" }),
    );
    expect(() => validateContentHash("")).toThrowError(
      expect.objectContaining({ code: "INVALID_CONTENT_HASH" }),
    );
    expect(() => validateContentHash("A".repeat(64))).toThrowError(
      expect.objectContaining({ code: "INVALID_CONTENT_HASH" }),
    );
    expect(() => validateContentHash("abc123")).toThrowError(
      expect.objectContaining({ code: "INVALID_CONTENT_HASH" }),
    );
  });
});

describe("containment with injected filesystem", () => {
  it("rejects symlinked root, non-directory root, ELOOP, EACCES, and unexpected errors", async () => {
    const symlinkFs: ContainmentFs = {
      lstat: () => Promise.resolve(makeStats({ isSymbolicLink: () => true })),
      realpath: (p) => Promise.resolve(p),
    };
    await expect(verifyWorkspaceRoot("/ws", symlinkFs)).rejects.toMatchObject({
      code: "PATH_NOT_ALLOWED",
    });

    const fileRootFs: ContainmentFs = {
      lstat: () => Promise.resolve(makeStats({ isFile: () => true })),
      realpath: (p) => Promise.resolve(p),
    };
    await expect(verifyWorkspaceRoot("/ws", fileRootFs)).rejects.toMatchObject({
      code: "UNSAFE_FILE_TYPE",
    });

    const eloopFs: ContainmentFs = {
      lstat: () => Promise.reject(Object.assign(new Error("loop"), { code: "ELOOP" })),
      realpath: (p) => Promise.resolve(p),
    };
    await expect(verifyWorkspaceRoot("/ws", eloopFs)).rejects.toMatchObject({
      code: "PATH_NOT_ALLOWED",
    });

    const eaccesFs: ContainmentFs = {
      lstat: () => Promise.reject(Object.assign(new Error("denied"), { code: "EACCES" })),
      realpath: (p) => Promise.resolve(p),
    };
    await expect(verifyWorkspaceRoot("/ws", eaccesFs)).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });

    const unknownFs: ContainmentFs = {
      lstat: () => Promise.reject(Object.assign(new Error("/secret/os"), { code: "EIO" })),
      realpath: (p) => Promise.resolve(p),
    };
    await expect(verifyWorkspaceRoot("/ws", unknownFs)).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof WorkspaceError &&
        error.code === "READ_FAILED" &&
        !error.message.includes("/secret/os")
      );
    });
  });

  it("rejects realpath escapes even if lstat reports regular directory/file", async () => {
    const escapeDirFs: ContainmentFs = {
      lstat: () => Promise.resolve(makeStats({ isDirectory: () => true })),
      realpath: (target) => Promise.resolve(target === "/ws" ? "/ws" : "/outside/reports"),
    };
    await expect(
      resolveContainedDirectory("/ws", ["reports"], { platform: "linux", fs: escapeDirFs }),
    ).rejects.toMatchObject({ code: "PATH_NOT_ALLOWED" });

    const escapeFileFs: ContainmentFs = {
      lstat: (target) =>
        Promise.resolve(
          makeStats({
            isDirectory: () => !target.endsWith(".json"),
            isFile: () => target.endsWith(".json"),
          }),
        ),
      realpath: (target) =>
        Promise.resolve(target.endsWith(".json") ? "/outside/secret.json" : target),
    };
    await expect(
      resolveContainedFile("/ws", ["reports"], "investigation.json", {
        platform: "linux",
        fs: escapeFileFs,
      }),
    ).rejects.toMatchObject({ code: "PATH_NOT_ALLOWED" });
  });

  it("rejects non-regular files (FIFO/socket) and symlinked files", async () => {
    const fifoFs: ContainmentFs = {
      lstat: (target) =>
        Promise.resolve(
          makeStats({
            isDirectory: () => !target.endsWith(".json"),
            isFIFO: () => target.endsWith(".json"),
          }),
        ),
      realpath: (target) => Promise.resolve(target),
    };
    await expect(
      resolveContainedFile("/ws", ["reports"], "investigation.json", {
        platform: "linux",
        fs: fifoFs,
      }),
    ).rejects.toMatchObject({ code: "UNSAFE_FILE_TYPE" });

    const symlinkFileFs: ContainmentFs = {
      lstat: (target) =>
        Promise.resolve(
          makeStats({
            isDirectory: () => !target.endsWith(".json"),
            isSymbolicLink: () => target.endsWith(".json"),
          }),
        ),
      realpath: (target) => Promise.resolve(target),
    };
    await expect(
      resolveContainedFile("/ws", ["reports"], "investigation.json", {
        platform: "linux",
        fs: symlinkFileFs,
      }),
    ).rejects.toMatchObject({ code: "PATH_NOT_ALLOWED" });
  });

  it("rejects regular files with multiple hard links while allowing directories with nlink > 1", async () => {
    const multiLinkFileFs: ContainmentFs = {
      lstat: (target) =>
        Promise.resolve(
          makeStats({
            isDirectory: () => !target.endsWith(".json"),
            isFile: () => target.endsWith(".json"),
            nlink: target.endsWith(".json") ? 2n : 5n,
          }),
        ),
      realpath: (target) => Promise.resolve(target),
    };
    await expect(
      resolveContainedFile("/ws", ["reports"], "investigation.json", {
        platform: "linux",
        fs: multiLinkFileFs,
      }),
    ).rejects.toMatchObject({ code: "UNSAFE_FILE_TYPE" });

    const singleLinkFileFs: ContainmentFs = {
      lstat: (target) =>
        Promise.resolve(
          makeStats({
            isDirectory: () => !target.endsWith(".json"),
            isFile: () => target.endsWith(".json"),
            nlink: target.endsWith(".json") ? 1n : 5n,
          }),
        ),
      realpath: (target) => Promise.resolve(target),
    };
    await expect(
      resolveContainedFile("/ws", ["reports"], "investigation.json", {
        platform: "linux",
        fs: singleLinkFileFs,
      }),
    ).resolves.toMatchObject({ canonicalPath: "/ws/reports/investigation.json" });
  });

  it("handles deletion marker permission and IO errors cleanly", async () => {
    const deniedFs: ContainmentFs = {
      lstat: (target) =>
        target.includes("deleted")
          ? Promise.reject(Object.assign(new Error("denied"), { code: "EACCES" }))
          : Promise.resolve(makeStats({ isDirectory: () => true })),
      realpath: (target) => Promise.resolve(target),
    };
    await expect(
      isReportMarkedDeleted("/ws", "abcdef", { platform: "linux", fs: deniedFs }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

    const markerDeniedFs: ContainmentFs = {
      lstat: (target) =>
        target.endsWith(".json")
          ? Promise.reject(Object.assign(new Error("denied"), { code: "EACCES" }))
          : Promise.resolve(makeStats({ isDirectory: () => true })),
      realpath: (target) => Promise.resolve(target),
    };
    await expect(
      isReportMarkedDeleted("/ws", "abcdef", { platform: "linux", fs: markerDeniedFs }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

    const markerIoFs: ContainmentFs = {
      lstat: (target) =>
        target.endsWith(".json")
          ? Promise.reject(Object.assign(new Error("io"), { code: "EIO" }))
          : Promise.resolve(makeStats({ isDirectory: () => true })),
      realpath: (target) => Promise.resolve(target),
    };
    await expect(
      isReportMarkedDeleted("/ws", "abcdef", { platform: "linux", fs: markerIoFs }),
    ).rejects.toMatchObject({ code: "READ_FAILED" });
  });
});
