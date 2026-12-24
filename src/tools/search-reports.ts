import type { McpServer, RegisteredTool } from "@modelcontextprotocol/server";
import {
  SearchReportsInputSchema,
  SearchReportsOutputSchema,
  searchReports,
} from "../domain/search-service.js";
import type { AppDependencies } from "../server/compose.js";
import {
  registerReadOnlyTool,
  type ToolRegistry,
  type ToolRegistrationEnvironment,
} from "../server/register-tool.js";

export const SEARCH_REPORTS_TOOL_NAME = "search_reports";

export function registerSearchReportsTool(
  server: McpServer,
  registry: ToolRegistry,
  env: ToolRegistrationEnvironment<AppDependencies>,
): RegisteredTool {
  return registerReadOnlyTool(server, registry, env, {
    name: SEARCH_REPORTS_TOOL_NAME,
    title: "Search Reports",
    description:
      "Search existing local saved PH0MBER reports using bounded, case-insensitive, Unicode NFKC literal keyword matching (no regular expressions, no SQLite/cache writes). Searches only explicitly permitted fields (subject, findings, evidence, article, sources) — never credentials, arbitrary metadata, raw snapshots, or deleted reports. By default, excludes rejected, different-identity and unverified Crossref publication findings and their linked evidence. Strict mode omits query terms and snippets, but hidden text can still match. Report IDs, ranks and scopes can reveal that a term occurs. Use partial_results and reports_not_inspected to detect bounded scans.",
    inputSchema: SearchReportsInputSchema,
    outputSchema: SearchReportsOutputSchema,
    handler: (input, context) =>
      searchReports(context.deps.adapter, input, context.signal, context.deps.privacyPolicy),
  });
}
