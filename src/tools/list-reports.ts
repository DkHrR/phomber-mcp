import type { McpServer, RegisteredTool } from "@modelcontextprotocol/server";
import {
  ListReportsInputSchema,
  ListReportsOutputSchema,
  listReports,
} from "../domain/report-service.js";
import type { AppDependencies } from "../server/compose.js";
import {
  registerReadOnlyTool,
  type ToolRegistry,
  type ToolRegistrationEnvironment,
} from "../server/register-tool.js";

export const LIST_REPORTS_TOOL_NAME = "list_reports";

export function registerListReportsTool(
  server: McpServer,
  registry: ToolRegistry,
  env: ToolRegistrationEnvironment<AppDependencies>,
): RegisteredTool {
  return registerReadOnlyTool(server, registry, env, {
    name: LIST_REPORTS_TOOL_NAME,
    title: "List Reports",
    description:
      "Discover saved local PH0MBER investigations with minimal summary metadata, counts, deterministic sorting, and cursor pagination without loading full report bodies. Use this first (or search_reports) to obtain report_id values for get_report, get_evidence, get_citations, and compare_report_versions. In strict privacy mode, returned report_id values are session-scoped opaque rpt_ tokens usable across tools in the same session. Pass pagination.next_cursor back with identical filters and sort parameters for subsequent pages. Corrupt reports are skipped and reported in skipped_corrupt_reports.",
    inputSchema: ListReportsInputSchema,
    outputSchema: ListReportsOutputSchema,
    handler: (input, context) =>
      listReports(context.deps.adapter, input, context.signal, context.deps.privacyPolicy),
  });
}
