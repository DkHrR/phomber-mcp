import { McpServer } from "@modelcontextprotocol/server";
import { createAppDependencies, type AppDependencies } from "./server/compose.js";
import { ToolRegistry, type ToolRegistrationEnvironment } from "./server/register-tool.js";
import { registerCompareReportVersionsTool } from "./tools/compare-report-versions.js";
import { registerGetCitationsTool } from "./tools/get-citations.js";
import { registerGetEvidenceTool } from "./tools/get-evidence.js";
import { registerGetReportTool } from "./tools/get-report.js";
import { registerListReportsTool } from "./tools/list-reports.js";
import { registerSearchReportsTool } from "./tools/search-reports.js";
import { registerServerInfoTool } from "./tools/server-info.js";

export type ToolRegistrar = (
  server: McpServer,
  registry: ToolRegistry,
  env: ToolRegistrationEnvironment<AppDependencies>,
) => void;

export interface CreateServerOptions {
  readonly dependencies?: AppDependencies;
}

export interface ServerInstance {
  readonly server: McpServer;
  readonly registry: ToolRegistry;
  readonly dependencies: AppDependencies;
}

/**
 * Constructs an isolated `McpServer` instance with explicit dependencies,
 * per-instance duplicate protection, and read-only tool registration.
 *
 * Production callers must pass no extra registrars so the seven approved
 * read-only tools (`server_info` plus the six investigation tools) remain
 * the only publicly discoverable tools.
 */
export function createServerInstance(
  dependencies: AppDependencies = createAppDependencies(),
  extraRegistrars: readonly ToolRegistrar[] = [],
): ServerInstance {
  const server = new McpServer(
    {
      name: dependencies.metadata.name,
      version: dependencies.metadata.version,
    },
    {
      capabilities: {
        tools: {},
      },
    },
  );

  const registry = new ToolRegistry();
  const env: ToolRegistrationEnvironment<AppDependencies> = Object.freeze({
    deps: dependencies,
    logger: dependencies.logger,
    maxResponseBytes: dependencies.config.maxResponseBytes,
    responsePolicy: dependencies.responsePolicy,
    resourceGuard: dependencies.resourceGuard,
  });

  registerServerInfoTool(server, registry, env);
  registerListReportsTool(server, registry, env);
  registerGetReportTool(server, registry, env);
  registerGetEvidenceTool(server, registry, env);
  registerGetCitationsTool(server, registry, env);
  registerSearchReportsTool(server, registry, env);
  registerCompareReportVersionsTool(server, registry, env);

  for (const register of extraRegistrars) {
    register(server, registry, env);
  }

  return Object.freeze({ server, registry, dependencies });
}

export function createServer(options: CreateServerOptions = {}): McpServer {
  return createServerInstance(options.dependencies).server;
}
