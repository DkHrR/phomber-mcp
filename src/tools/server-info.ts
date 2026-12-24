import type { McpServer, RegisteredTool } from "@modelcontextprotocol/server";
import { z } from "zod/v4";
import { PACKAGE_METADATA, type PackageMetadata } from "../config/metadata.js";
import type { AppDependencies } from "../server/compose.js";
import {
  registerReadOnlyTool,
  type ToolRegistry,
  type ToolRegistrationEnvironment,
} from "../server/register-tool.js";

export const SERVER_INFO_TOOL_NAME = "server_info";

export const ServerInfoInputSchema = z.object({}).strict();

export const ServerInfoOutputSchema = z
  .object({
    name: z.string().min(1),
    version: z.string().min(1),
    transport: z.literal("stdio"),
    readOnly: z.literal(true),
    status: z.literal("ready"),
  })
  .strict();

export type ServerInfo = z.infer<typeof ServerInfoOutputSchema>;

export function getServerInfo(metadata: PackageMetadata = PACKAGE_METADATA): ServerInfo {
  return ServerInfoOutputSchema.parse({
    name: metadata.name,
    version: metadata.version,
    transport: "stdio",
    readOnly: true,
    status: "ready",
  });
}

export function registerServerInfoTool(
  server: McpServer,
  registry: ToolRegistry,
  env: ToolRegistrationEnvironment<AppDependencies>,
): RegisteredTool {
  return registerReadOnlyTool(server, registry, env, {
    name: SERVER_INFO_TOOL_NAME,
    title: "Server Info",
    description:
      "Diagnostic tool to confirm MCP discovery, connectivity, and read-only server metadata. Does not access the PH0MBER workspace or host environment.",
    inputSchema: ServerInfoInputSchema,
    outputSchema: ServerInfoOutputSchema,
    handler: (_input, context) => getServerInfo(context.deps.metadata),
  });
}
