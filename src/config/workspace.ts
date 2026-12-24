import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod/v4";
import { WorkspaceError } from "../errors/workspace-error.js";

/**
 * Default input file limits derived from verified upstream PH0MBER Gen2 formats:
 * - investigation.json & revisions/<sha256>.json can embed up to 1.5 MB base64 portrait
 *   plus up to 30 AI sections × 100 blocks × 6,000 chars.
 * - snapshots/<sha256>.json wrap HTTP responses capped at 2 MB upstream (plus PDF text).
 *
 * These limits are independent from the future MCP response-size budget.
 */
export const DEFAULT_MAX_INVESTIGATION_BYTES = 16 * 1024 * 1024; // 16 MiB
export const DEFAULT_MAX_REVISION_BYTES = 16 * 1024 * 1024; // 16 MiB
export const DEFAULT_MAX_SNAPSHOT_BYTES = 4 * 1024 * 1024; // 4 MiB
export const DEFAULT_MAX_DIRECTORY_ENTRIES = 10_000;

export const MIN_CONFIGURABLE_FILE_BYTES = 1024; // 1 KiB
export const MAX_CONFIGURABLE_INVESTIGATION_BYTES = 32 * 1024 * 1024; // 32 MiB
export const MAX_CONFIGURABLE_REVISION_BYTES = 32 * 1024 * 1024; // 32 MiB
export const MAX_CONFIGURABLE_SNAPSHOT_BYTES = 16 * 1024 * 1024; // 16 MiB
export const MAX_CONFIGURABLE_DIRECTORY_ENTRIES = 100_000;

export const DEFAULT_WORKSPACE_DIR_NAME = ".phomber";

const BYTE_LIMIT_SCHEMA = (max: number) =>
  z.number().int().finite().min(MIN_CONFIGURABLE_FILE_BYTES).max(max);

export const WorkspaceConfigInputSchema = z
  .object({
    workspaceRoot: z.string().min(1).optional(),
    maxInvestigationBytes: BYTE_LIMIT_SCHEMA(MAX_CONFIGURABLE_INVESTIGATION_BYTES).optional(),
    maxRevisionBytes: BYTE_LIMIT_SCHEMA(MAX_CONFIGURABLE_REVISION_BYTES).optional(),
    maxSnapshotBytes: BYTE_LIMIT_SCHEMA(MAX_CONFIGURABLE_SNAPSHOT_BYTES).optional(),
    maxDirectoryEntries: z
      .number()
      .int()
      .finite()
      .min(1)
      .max(MAX_CONFIGURABLE_DIRECTORY_ENTRIES)
      .optional(),
  })
  .strict();

export type WorkspaceConfigInput = z.infer<typeof WorkspaceConfigInputSchema>;

export interface WorkspaceConfig {
  readonly workspaceRoot: string;
  readonly source: "explicit" | "env" | "default";
  readonly maxInvestigationBytes: number;
  readonly maxRevisionBytes: number;
  readonly maxSnapshotBytes: number;
  readonly maxDirectoryEntries: number;
}

export interface WorkspaceConfigRuntimeOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
  readonly platform?: NodeJS.Platform;
}

function validateConfiguredRoot(raw: string, platform: NodeJS.Platform): string {
  if (raw.length === 0 || raw.trim().length === 0) {
    throw new WorkspaceError("INVALID_CONFIGURATION", "Workspace path must be a non-empty string.");
  }
  if (raw.includes("\0")) {
    throw new WorkspaceError(
      "INVALID_CONFIGURATION",
      "Workspace path contains disallowed control characters.",
    );
  }
  if (platform === "win32") {
    // Reject Windows alternate data stream syntax and device namespace prefixes.
    if (/^\\\\[.?]\\/.test(raw)) {
      throw new WorkspaceError(
        "INVALID_CONFIGURATION",
        "Workspace path must not use a Windows device namespace.",
      );
    }
    const withoutDrive = /^[A-Za-z]:/.test(raw) ? raw.slice(2) : raw;
    if (withoutDrive.includes(":")) {
      throw new WorkspaceError(
        "INVALID_CONFIGURATION",
        "Workspace path must not contain alternate data stream syntax.",
      );
    }
    return path.win32.resolve(raw);
  }
  return path.posix.resolve(raw);
}

function parseOptionalEnvInt(
  raw: string | undefined,
  max: number,
  label: string,
): number | undefined {
  if (raw === undefined || raw.trim() === "") {
    return undefined;
  }
  if (!/^\d+$/.test(raw.trim())) {
    throw new WorkspaceError(
      "INVALID_CONFIGURATION",
      `Environment setting ${label} must be a positive integer.`,
    );
  }
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value) || value < MIN_CONFIGURABLE_FILE_BYTES || value > max) {
    throw new WorkspaceError(
      "INVALID_CONFIGURATION",
      `Environment setting ${label} is outside the allowed range.`,
    );
  }
  return value;
}

/**
 * Resolves and validates workspace configuration purely at runtime without
 * performing any filesystem access or modifying process.env.
 */
export function resolveWorkspaceConfig(
  input: WorkspaceConfigInput = {},
  runtime: WorkspaceConfigRuntimeOptions = {},
): WorkspaceConfig {
  const parsed = WorkspaceConfigInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new WorkspaceError(
      "INVALID_CONFIGURATION",
      "Workspace configuration failed schema validation.",
    );
  }

  const env = runtime.env ?? process.env;
  const platform = runtime.platform ?? process.platform;
  const envHome = env["PHOMBER_HOME"];
  const envMaxFileBytes = parseOptionalEnvInt(
    env["PHOMBER_MCP_MAX_FILE_BYTES"],
    MAX_CONFIGURABLE_INVESTIGATION_BYTES,
    "PHOMBER_MCP_MAX_FILE_BYTES",
  );

  let source: WorkspaceConfig["source"];
  let rawRoot: string;

  if (parsed.data.workspaceRoot !== undefined) {
    source = "explicit";
    rawRoot = parsed.data.workspaceRoot;
  } else if (envHome !== undefined && envHome.length > 0) {
    source = "env";
    rawRoot = envHome;
  } else {
    const resolvedHome = runtime.homeDir ?? homedir();
    if (resolvedHome.trim().length === 0 || resolvedHome.includes("\0")) {
      throw new WorkspaceError(
        "INVALID_CONFIGURATION",
        "Unable to determine a valid default home directory.",
      );
    }
    const pathApi = platform === "win32" ? path.win32 : path.posix;
    source = "default";
    rawRoot = pathApi.join(resolvedHome, DEFAULT_WORKSPACE_DIR_NAME);
  }

  const workspaceRoot = validateConfiguredRoot(rawRoot, platform);

  const defaultMaxInvestigation = envMaxFileBytes ?? DEFAULT_MAX_INVESTIGATION_BYTES;
  const defaultMaxRevision = envMaxFileBytes ?? DEFAULT_MAX_REVISION_BYTES;
  const defaultMaxSnapshot =
    envMaxFileBytes !== undefined
      ? Math.min(envMaxFileBytes, MAX_CONFIGURABLE_SNAPSHOT_BYTES)
      : DEFAULT_MAX_SNAPSHOT_BYTES;

  return Object.freeze({
    workspaceRoot,
    source,
    maxInvestigationBytes: parsed.data.maxInvestigationBytes ?? defaultMaxInvestigation,
    maxRevisionBytes: parsed.data.maxRevisionBytes ?? defaultMaxRevision,
    maxSnapshotBytes: parsed.data.maxSnapshotBytes ?? defaultMaxSnapshot,
    maxDirectoryEntries: parsed.data.maxDirectoryEntries ?? DEFAULT_MAX_DIRECTORY_ENTRIES,
  });
}
