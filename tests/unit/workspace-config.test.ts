import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_DIRECTORY_ENTRIES,
  DEFAULT_MAX_INVESTIGATION_BYTES,
  DEFAULT_MAX_REVISION_BYTES,
  DEFAULT_MAX_SNAPSHOT_BYTES,
  resolveWorkspaceConfig,
} from "../../src/config/workspace.js";
import { WorkspaceError, isWorkspaceError } from "../../src/errors/workspace-error.js";

describe("resolveWorkspaceConfig", () => {
  it("uses an explicit workspace root with safe defaults", () => {
    const config = resolveWorkspaceConfig(
      { workspaceRoot: "/synthetic/workspace" },
      { env: {}, platform: "linux", homeDir: "/home/tester" },
    );

    expect(config).toEqual({
      workspaceRoot: path.posix.resolve("/synthetic/workspace"),
      source: "explicit",
      maxInvestigationBytes: DEFAULT_MAX_INVESTIGATION_BYTES,
      maxRevisionBytes: DEFAULT_MAX_REVISION_BYTES,
      maxSnapshotBytes: DEFAULT_MAX_SNAPSHOT_BYTES,
      maxDirectoryEntries: DEFAULT_MAX_DIRECTORY_ENTRIES,
    });
    expect(Object.isFrozen(config)).toBe(true);
  });

  it("supports PHOMBER_HOME without modifying process.env", () => {
    const before = process.env["PHOMBER_HOME"];
    const config = resolveWorkspaceConfig(
      {},
      { env: { PHOMBER_HOME: "/env/phomber-home" }, platform: "linux", homeDir: "/home/tester" },
    );

    expect(config.source).toBe("env");
    expect(config.workspaceRoot).toBe("/env/phomber-home");
    expect(process.env["PHOMBER_HOME"]).toBe(before);
  });

  it("resolves default workspace from injected homeDir on POSIX and Windows", () => {
    const posixConfig = resolveWorkspaceConfig(
      {},
      { env: {}, platform: "linux", homeDir: "/home/synthetic-user" },
    );
    expect(posixConfig.source).toBe("default");
    expect(posixConfig.workspaceRoot).toBe("/home/synthetic-user/.phomber");

    const winConfig = resolveWorkspaceConfig(
      {},
      { env: {}, platform: "win32", homeDir: "C:\\Users\\Synthetic" },
    );
    expect(winConfig.source).toBe("default");
    expect(winConfig.workspaceRoot).toBe("C:\\Users\\Synthetic\\.phomber");
  });

  it("applies validated PHOMBER_MCP_MAX_FILE_BYTES while capping snapshot max", () => {
    const config = resolveWorkspaceConfig(
      { workspaceRoot: "/synthetic/ws" },
      { env: { PHOMBER_MCP_MAX_FILE_BYTES: "20971520" }, platform: "linux" },
    );
    expect(config.maxInvestigationBytes).toBe(20 * 1024 * 1024);
    expect(config.maxRevisionBytes).toBe(20 * 1024 * 1024);
    expect(config.maxSnapshotBytes).toBe(16 * 1024 * 1024);

    const lowConfig = resolveWorkspaceConfig(
      { workspaceRoot: "/synthetic/ws" },
      { env: { PHOMBER_MCP_MAX_FILE_BYTES: "2048" }, platform: "linux" },
    );
    expect(lowConfig.maxInvestigationBytes).toBe(2048);
    expect(lowConfig.maxRevisionBytes).toBe(2048);
    expect(lowConfig.maxSnapshotBytes).toBe(2048);
  });

  it("rejects invalid configuration without leaking input paths", () => {
    const cases: Array<() => unknown> = [
      () => resolveWorkspaceConfig({ workspaceRoot: "   " }, { env: {}, platform: "linux" }),
      () =>
        resolveWorkspaceConfig(
          { workspaceRoot: "/secret/path\0bad" },
          { env: {}, platform: "linux" },
        ),
      () =>
        resolveWorkspaceConfig(
          { workspaceRoot: "C:\\secret\\ws:ads" },
          { env: {}, platform: "win32" },
        ),
      () =>
        resolveWorkspaceConfig(
          { workspaceRoot: "\\\\?\\C:\\secret\\ws" },
          { env: {}, platform: "win32" },
        ),
      () =>
        resolveWorkspaceConfig(
          { workspaceRoot: "/ws", maxInvestigationBytes: 10 },
          { env: {}, platform: "linux" },
        ),
      () =>
        resolveWorkspaceConfig(
          { workspaceRoot: "/ws" },
          { env: { PHOMBER_MCP_MAX_FILE_BYTES: "not-a-number" }, platform: "linux" },
        ),
      () =>
        resolveWorkspaceConfig(
          { workspaceRoot: "/ws" },
          { env: { PHOMBER_MCP_MAX_FILE_BYTES: "512" }, platform: "linux" },
        ),
      () => resolveWorkspaceConfig({}, { env: {}, platform: "linux", homeDir: "   " }),
    ];

    for (const run of cases) {
      let caught: unknown;
      try {
        run();
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(WorkspaceError);
      const err = caught as WorkspaceError;
      expect(err.code).toBe("INVALID_CONFIGURATION");
      expect(err.message).not.toContain("/secret/");
      expect(err.message).not.toContain("C:\\secret");
    }
  });

  it("rejects unknown keys via strict Zod schema and serializes WorkspaceError cleanly", () => {
    let caught: unknown;
    try {
      resolveWorkspaceConfig(
        { workspaceRoot: "/ws", unknownKey: true } as unknown as { workspaceRoot: string },
        { env: {}, platform: "linux" },
      );
    } catch (error) {
      caught = error;
    }
    expect(isWorkspaceError(caught)).toBe(true);
    expect(isWorkspaceError(new Error("plain"))).toBe(false);
    expect((caught as WorkspaceError).toJSON()).toEqual({
      code: "INVALID_CONFIGURATION",
      message: "Workspace configuration failed schema validation.",
      retryable: false,
    });
  });
});
