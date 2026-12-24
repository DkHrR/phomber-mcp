import { createPhomberAdapter, type PhomberDataAdapter } from "../adapters/phomber-adapter.js";
import { PACKAGE_METADATA, type PackageMetadata } from "../config/metadata.js";
import {
  resolveServerConfig,
  type ServerConfig,
  type ServerConfigInput,
} from "../config/server.js";
import type { WorkspaceConfigRuntimeOptions } from "../config/workspace.js";
import {
  createDefenseInDepthResponsePolicy,
  createPrivacyPolicy,
  type PrivacyPolicy,
} from "../security/privacy-policy.js";
import { createStderrLogger, type Logger } from "../utils/logger.js";
import { PhomberWorkspaceReader, type WorkspaceReaderDependencies } from "../workspace/reader.js";
import { ResourceGuard } from "./resource-guard.js";
import type { ResponsePolicy } from "./response.js";

/**
 * Explicit application dependency bundle injected into the MCP server factory.
 * Composing dependencies performs zero PH0MBER workspace filesystem access, zero
 * investigation reads, and zero directory creation.
 */
export interface AppDependencies {
  readonly config: ServerConfig;
  readonly metadata: PackageMetadata;
  readonly reader: PhomberWorkspaceReader;
  readonly adapter: PhomberDataAdapter;
  readonly logger: Logger;
  readonly privacyPolicy: PrivacyPolicy;
  readonly resourceGuard: ResourceGuard;
  readonly responsePolicy: ResponsePolicy;
}

export interface ComposeDependenciesOptions {
  readonly configInput?: ServerConfigInput;
  readonly config?: ServerConfig;
  readonly runtime?: WorkspaceConfigRuntimeOptions;
  readonly readerDeps?: WorkspaceReaderDependencies;
  readonly reader?: PhomberWorkspaceReader;
  readonly adapter?: PhomberDataAdapter;
  readonly logger?: Logger;
  readonly metadata?: PackageMetadata;
  readonly privacyPolicy?: PrivacyPolicy;
  readonly resourceGuard?: ResourceGuard;
  readonly responsePolicy?: ResponsePolicy;
}

export function createAppDependencies(options: ComposeDependenciesOptions = {}): AppDependencies {
  const config =
    options.config ?? resolveServerConfig(options.configInput ?? {}, options.runtime ?? {});
  const metadata = options.metadata ?? PACKAGE_METADATA;
  const logger = options.logger ?? createStderrLogger(config.logLevel);
  const reader =
    options.reader ?? new PhomberWorkspaceReader(config.workspace, options.readerDeps ?? {});
  const adapter =
    options.adapter ?? createPhomberAdapter(reader, { complexityLimits: config.complexityLimits });
  const privacyPolicy = options.privacyPolicy ?? createPrivacyPolicy(config.privacyMode);
  const resourceGuard = options.resourceGuard ?? new ResourceGuard(config.resourceLimits);
  const responsePolicy =
    options.responsePolicy ?? createDefenseInDepthResponsePolicy(privacyPolicy);

  return Object.freeze({
    config,
    metadata,
    reader,
    adapter,
    logger,
    privacyPolicy,
    resourceGuard,
    responsePolicy,
  });
}
