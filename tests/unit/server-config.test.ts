import { describe, expect, it } from "vitest";
import {
  DEFAULT_LOG_LEVEL,
  DEFAULT_MAX_RESPONSE_BYTES,
  MAX_CONFIGURABLE_RESPONSE_BYTES,
  MIN_CONFIGURABLE_RESPONSE_BYTES,
  resolveServerConfig,
} from "../../src/config/server.js";
import { DEFAULT_JSON_COMPLEXITY_LIMITS } from "../../src/security/json-complexity.js";
import { WorkspaceError } from "../../src/errors/workspace-error.js";

describe("resolveServerConfig", () => {
  it("resolves immutable defaults without touching process.env or filesystem", () => {
    const config = resolveServerConfig(
      {},
      { env: {}, homeDir: "/virtual/home", platform: "linux" },
    );

    expect(config.maxResponseBytes).toBe(DEFAULT_MAX_RESPONSE_BYTES);
    expect(config.logLevel).toBe(DEFAULT_LOG_LEVEL);
    expect(config.privacyMode).toBe("standard");
    expect(config.resourceLimits).toEqual({
      maxConcurrentRequests: 4,
      maxRequestsPerMinute: 120,
      requestTimeoutMs: 15_000,
    });
    expect(config.complexityLimits).toEqual(DEFAULT_JSON_COMPLEXITY_LIMITS);
    expect(config.workspace.source).toBe("default");
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.workspace)).toBe(true);
    expect(Object.isFrozen(config.complexityLimits)).toBe(true);
    expect(Object.isFrozen(config.resourceLimits)).toBe(true);
  });

  it("supports trusted env vars and explicit overrides (explicit takes precedence)", () => {
    const fromEnv = resolveServerConfig(
      {},
      {
        env: {
          PHOMBER_HOME: "/virtual/phomber",
          PHOMBER_MCP_MAX_RESPONSE_BYTES: "32768",
          PHOMBER_MCP_LOG_LEVEL: "WARN",
          PHOMBER_MCP_PRIVACY_MODE: "STRICT",
          PHOMBER_MCP_MAX_CONCURRENT_REQUESTS: "8",
          PHOMBER_MCP_MAX_REQUESTS_PER_MINUTE: "60",
          PHOMBER_MCP_REQUEST_TIMEOUT_MS: "5000",
        },
        platform: "linux",
      },
    );
    expect(fromEnv.workspace.workspaceRoot).toBe("/virtual/phomber");
    expect(fromEnv.maxResponseBytes).toBe(32_768);
    expect(fromEnv.logLevel).toBe("warn");
    expect(fromEnv.privacyMode).toBe("strict");
    expect(fromEnv.resourceLimits).toEqual({
      maxConcurrentRequests: 8,
      maxRequestsPerMinute: 60,
      requestTimeoutMs: 5_000,
    });

    const overridden = resolveServerConfig(
      {
        workspace: { workspaceRoot: "/override/ws" },
        maxResponseBytes: MIN_CONFIGURABLE_RESPONSE_BYTES,
        complexityLimits: { maxDepth: 12 },
        logLevel: "silent",
      },
      {
        env: {
          PHOMBER_HOME: "/virtual/phomber",
          PHOMBER_MCP_MAX_RESPONSE_BYTES: "32768",
          PHOMBER_MCP_LOG_LEVEL: "info",
        },
        platform: "linux",
      },
    );
    expect(overridden.workspace.workspaceRoot).toBe("/override/ws");
    expect(overridden.maxResponseBytes).toBe(MIN_CONFIGURABLE_RESPONSE_BYTES);
    expect(overridden.complexityLimits.maxDepth).toBe(12);
    expect(overridden.logLevel).toBe("silent");
  });

  it("treats blank env vars as unset", () => {
    const config = resolveServerConfig(
      {},
      {
        env: {
          PHOMBER_MCP_MAX_RESPONSE_BYTES: "   ",
          PHOMBER_MCP_LOG_LEVEL: "",
        },
        homeDir: "/virtual/home",
        platform: "linux",
      },
    );
    expect(config.maxResponseBytes).toBe(DEFAULT_MAX_RESPONSE_BYTES);
    expect(config.logLevel).toBe(DEFAULT_LOG_LEVEL);
  });

  it("rejects invalid response bytes, log levels, unknown keys, and bad complexity limits", () => {
    const runtime = { env: {}, homeDir: "/virtual/home", platform: "linux" as const };

    expect(() =>
      resolveServerConfig({ maxResponseBytes: MAX_CONFIGURABLE_RESPONSE_BYTES + 1 }, runtime),
    ).toThrowError(WorkspaceError);

    expect(() =>
      resolveServerConfig({ maxResponseBytes: MIN_CONFIGURABLE_RESPONSE_BYTES - 1 }, runtime),
    ).toThrowError(expect.objectContaining({ code: "INVALID_CONFIGURATION" }));

    expect(() =>
      resolveServerConfig({}, { ...runtime, env: { PHOMBER_MCP_MAX_RESPONSE_BYTES: "abc" } }),
    ).toThrowError(expect.objectContaining({ code: "INVALID_CONFIGURATION" }));

    expect(() =>
      resolveServerConfig({}, { ...runtime, env: { PHOMBER_MCP_MAX_RESPONSE_BYTES: "512" } }),
    ).toThrowError(expect.objectContaining({ code: "INVALID_CONFIGURATION" }));

    expect(() =>
      resolveServerConfig({}, { ...runtime, env: { PHOMBER_MCP_LOG_LEVEL: "verbose" } }),
    ).toThrowError(expect.objectContaining({ code: "INVALID_CONFIGURATION" }));

    expect(() =>
      resolveServerConfig({ complexityLimits: { maxDepth: 999 } }, runtime),
    ).toThrowError(expect.objectContaining({ code: "INVALID_CONFIGURATION" }));

    expect(() =>
      resolveServerConfig({}, { ...runtime, env: { PHOMBER_MCP_PRIVACY_MODE: "off" } }),
    ).toThrowError(expect.objectContaining({ code: "INVALID_CONFIGURATION" }));

    expect(() =>
      resolveServerConfig({ privacyMode: "unredacted" as "standard" }, runtime),
    ).toThrowError(expect.objectContaining({ code: "INVALID_CONFIGURATION" }));

    expect(() =>
      resolveServerConfig({}, { ...runtime, env: { PHOMBER_MCP_MAX_CONCURRENT_REQUESTS: "999" } }),
    ).toThrowError(expect.objectContaining({ code: "INVALID_CONFIGURATION" }));

    expect(() =>
      resolveServerConfig({}, { ...runtime, env: { PHOMBER_MCP_REQUEST_TIMEOUT_MS: "50" } }),
    ).toThrowError(expect.objectContaining({ code: "INVALID_CONFIGURATION" }));

    expect(() =>
      resolveServerConfig({ unknownKey: true } as Record<string, unknown>, runtime),
    ).toThrowError(expect.objectContaining({ code: "INVALID_CONFIGURATION" }));
  });
});
