import { z } from "zod/v4";
import { WorkspaceError } from "../errors/workspace-error.js";
import {
  DEFAULT_JSON_COMPLEXITY_LIMITS,
  resolveJsonComplexityLimits,
  type JsonComplexityLimits,
} from "../security/json-complexity.js";
import { PRIVACY_MODES, type PrivacyMode } from "../security/privacy-policy.js";
import {
  DEFAULT_MAX_CONCURRENT_REQUESTS,
  DEFAULT_MAX_REQUESTS_PER_MINUTE,
  DEFAULT_REQUEST_TIMEOUT_MS,
  MAX_CONFIGURABLE_CONCURRENT_REQUESTS,
  MAX_CONFIGURABLE_REQUESTS_PER_MINUTE,
  MAX_CONFIGURABLE_REQUEST_TIMEOUT_MS,
  MIN_CONFIGURABLE_REQUEST_TIMEOUT_MS,
  type ResourceLimits,
} from "../server/resource-guard.js";
import { LOG_LEVELS, type LogLevel } from "../utils/logger.js";
import {
  resolveWorkspaceConfig,
  type WorkspaceConfig,
  type WorkspaceConfigInput,
  type WorkspaceConfigRuntimeOptions,
} from "./workspace.js";

/**
 * Default and configurable bounds for serialized MCP tool responses (UTF-8 bytes).
 * Kept strictly independent from input file byte limits in `config/workspace.ts`.
 */
export const DEFAULT_MAX_RESPONSE_BYTES = 64 * 1024; // 64 KiB
export const MIN_CONFIGURABLE_RESPONSE_BYTES = 1024; // 1 KiB
export const MAX_CONFIGURABLE_RESPONSE_BYTES = 512 * 1024; // 512 KiB
export const DEFAULT_LOG_LEVEL: LogLevel = "error";
export const DEFAULT_PRIVACY_MODE: PrivacyMode = "standard";

export const ENV_MAX_RESPONSE_BYTES = "PHOMBER_MCP_MAX_RESPONSE_BYTES";
export const ENV_LOG_LEVEL = "PHOMBER_MCP_LOG_LEVEL";
export const ENV_PRIVACY_MODE = "PHOMBER_MCP_PRIVACY_MODE";
export const ENV_MAX_CONCURRENT_REQUESTS = "PHOMBER_MCP_MAX_CONCURRENT_REQUESTS";
export const ENV_MAX_REQUESTS_PER_MINUTE = "PHOMBER_MCP_MAX_REQUESTS_PER_MINUTE";
export const ENV_REQUEST_TIMEOUT_MS = "PHOMBER_MCP_REQUEST_TIMEOUT_MS";

const LogLevelSchema = z.enum(LOG_LEVELS);
const PrivacyModeSchema = z.enum(PRIVACY_MODES);

export const ServerConfigInputSchema = z
  .object({
    workspace: z
      .object({
        workspaceRoot: z.string().min(1).optional(),
        maxInvestigationBytes: z.number().int().finite().positive().optional(),
        maxRevisionBytes: z.number().int().finite().positive().optional(),
        maxSnapshotBytes: z.number().int().finite().positive().optional(),
        maxDirectoryEntries: z.number().int().finite().positive().optional(),
      })
      .strict()
      .optional(),
    maxResponseBytes: z
      .number()
      .int()
      .finite()
      .min(MIN_CONFIGURABLE_RESPONSE_BYTES)
      .max(MAX_CONFIGURABLE_RESPONSE_BYTES)
      .optional(),
    complexityLimits: z
      .object({
        maxDepth: z.number().int().finite().optional(),
        maxNodes: z.number().int().finite().optional(),
        maxArrayLength: z.number().int().finite().optional(),
        maxObjectKeys: z.number().int().finite().optional(),
        maxStringLength: z.number().int().finite().optional(),
      })
      .strict()
      .optional(),
    logLevel: LogLevelSchema.optional(),
    privacyMode: PrivacyModeSchema.optional(),
    resourceLimits: z
      .object({
        maxConcurrentRequests: z
          .number()
          .int()
          .finite()
          .min(1)
          .max(MAX_CONFIGURABLE_CONCURRENT_REQUESTS)
          .optional(),
        maxRequestsPerMinute: z
          .number()
          .int()
          .finite()
          .min(1)
          .max(MAX_CONFIGURABLE_REQUESTS_PER_MINUTE)
          .optional(),
        requestTimeoutMs: z
          .number()
          .int()
          .finite()
          .min(MIN_CONFIGURABLE_REQUEST_TIMEOUT_MS)
          .max(MAX_CONFIGURABLE_REQUEST_TIMEOUT_MS)
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export interface ServerConfigInput {
  readonly workspace?: WorkspaceConfigInput;
  readonly maxResponseBytes?: number;
  readonly complexityLimits?: Partial<JsonComplexityLimits>;
  readonly logLevel?: LogLevel;
  readonly privacyMode?: PrivacyMode;
  readonly resourceLimits?: Partial<ResourceLimits>;
}

export interface ServerConfig {
  readonly workspace: WorkspaceConfig;
  readonly maxResponseBytes: number;
  readonly complexityLimits: JsonComplexityLimits;
  readonly logLevel: LogLevel;
  readonly privacyMode: PrivacyMode;
  readonly resourceLimits: ResourceLimits;
}

function parseOptionalBoundedIntEnv(
  raw: string | undefined,
  envName: string,
  min: number,
  max: number,
): number | undefined {
  if (raw === undefined || raw.trim() === "") {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new WorkspaceError(
      "INVALID_CONFIGURATION",
      `Environment setting ${envName} must be a positive integer.`,
    );
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new WorkspaceError(
      "INVALID_CONFIGURATION",
      `Environment setting ${envName} is outside the allowed range.`,
    );
  }
  return value;
}

function parseOptionalPrivacyModeEnv(raw: string | undefined): PrivacyMode | undefined {
  if (raw === undefined || raw.trim() === "") {
    return undefined;
  }
  const parsed = PrivacyModeSchema.safeParse(raw.trim().toLowerCase());
  if (!parsed.success) {
    throw new WorkspaceError(
      "INVALID_CONFIGURATION",
      `Environment setting ${ENV_PRIVACY_MODE} must be "standard" or "strict".`,
    );
  }
  return parsed.data;
}

function parseOptionalLogLevelEnv(raw: string | undefined): LogLevel | undefined {
  if (raw === undefined || raw.trim() === "") {
    return undefined;
  }
  const parsed = LogLevelSchema.safeParse(raw.trim().toLowerCase());
  if (!parsed.success) {
    throw new WorkspaceError(
      "INVALID_CONFIGURATION",
      `Environment setting ${ENV_LOG_LEVEL} is invalid.`,
    );
  }
  return parsed.data;
}

/**
 * Resolves immutable server runtime configuration purely in memory without
 * performing any filesystem access or mutating `process.env`.
 */
export function resolveServerConfig(
  input: ServerConfigInput = {},
  runtime: WorkspaceConfigRuntimeOptions = {},
): ServerConfig {
  const parsed = ServerConfigInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new WorkspaceError(
      "INVALID_CONFIGURATION",
      "Server configuration failed schema validation.",
    );
  }

  const env = runtime.env ?? process.env;
  const envMaxResponseBytes = parseOptionalBoundedIntEnv(
    env[ENV_MAX_RESPONSE_BYTES],
    ENV_MAX_RESPONSE_BYTES,
    MIN_CONFIGURABLE_RESPONSE_BYTES,
    MAX_CONFIGURABLE_RESPONSE_BYTES,
  );
  const envLogLevel = parseOptionalLogLevelEnv(env[ENV_LOG_LEVEL]);
  const envPrivacyMode = parseOptionalPrivacyModeEnv(env[ENV_PRIVACY_MODE]);
  const envMaxConcurrent = parseOptionalBoundedIntEnv(
    env[ENV_MAX_CONCURRENT_REQUESTS],
    ENV_MAX_CONCURRENT_REQUESTS,
    1,
    MAX_CONFIGURABLE_CONCURRENT_REQUESTS,
  );
  const envMaxRpm = parseOptionalBoundedIntEnv(
    env[ENV_MAX_REQUESTS_PER_MINUTE],
    ENV_MAX_REQUESTS_PER_MINUTE,
    1,
    MAX_CONFIGURABLE_REQUESTS_PER_MINUTE,
  );
  const envTimeoutMs = parseOptionalBoundedIntEnv(
    env[ENV_REQUEST_TIMEOUT_MS],
    ENV_REQUEST_TIMEOUT_MS,
    MIN_CONFIGURABLE_REQUEST_TIMEOUT_MS,
    MAX_CONFIGURABLE_REQUEST_TIMEOUT_MS,
  );

  const workspace = resolveWorkspaceConfig(input.workspace ?? {}, runtime);
  const complexityLimits = input.complexityLimits
    ? resolveJsonComplexityLimits(input.complexityLimits)
    : DEFAULT_JSON_COMPLEXITY_LIMITS;

  const resourceLimits: ResourceLimits = Object.freeze({
    maxConcurrentRequests:
      parsed.data.resourceLimits?.maxConcurrentRequests ??
      envMaxConcurrent ??
      DEFAULT_MAX_CONCURRENT_REQUESTS,
    maxRequestsPerMinute:
      parsed.data.resourceLimits?.maxRequestsPerMinute ??
      envMaxRpm ??
      DEFAULT_MAX_REQUESTS_PER_MINUTE,
    requestTimeoutMs:
      parsed.data.resourceLimits?.requestTimeoutMs ?? envTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
  });

  return Object.freeze({
    workspace,
    maxResponseBytes:
      parsed.data.maxResponseBytes ?? envMaxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES,
    complexityLimits,
    logLevel: parsed.data.logLevel ?? envLogLevel ?? DEFAULT_LOG_LEVEL,
    privacyMode: parsed.data.privacyMode ?? envPrivacyMode ?? DEFAULT_PRIVACY_MODE,
    resourceLimits,
  });
}
