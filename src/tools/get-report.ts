import type { McpServer, RegisteredTool } from "@modelcontextprotocol/server";
import {
  GetReportInputSchema,
  GetReportOutputSchema,
  getReportSummary,
} from "../domain/report-service.js";
import type { AppDependencies } from "../server/compose.js";
import {
  registerReadOnlyTool,
  type ToolRegistry,
  type ToolRegistrationEnvironment,
} from "../server/register-tool.js";

export const GET_REPORT_TOOL_NAME = "get_report";

export function registerGetReportTool(
  server: McpServer,
  registry: ToolRegistry,
  env: ToolRegistrationEnvironment<AppDependencies>,
): RegisteredTool {
  return registerReadOnlyTool(server, registry, env, {
    name: GET_REPORT_TOOL_NAME,
    title: "Get Report",
    description:
      "Retrieve a bounded, allowlisted summary of one saved PH0MBER investigation (current investigation.json or a specific verified revision_hash). Obtain report_id from list_reports or search_reports, and discover revision_hash values from available_revisions.hashes (integrity_verified_on_list is false: if a hash fails with INTEGRITY_MISMATCH, try another hash). Excludes raw input objects, credentials, base64 portraits, raw snapshots, and unbounded article prose. Use get_evidence for excerpts, get_citations for source linkage, and compare_report_versions to diff revisions. If RESPONSE_TOO_LARGE occurs, narrow sections or lower findings_limit/sources_limit.",
    inputSchema: GetReportInputSchema,
    outputSchema: GetReportOutputSchema,
    handler: (input, context) =>
      getReportSummary(context.deps.adapter, input, context.signal, context.deps.privacyPolicy),
  });
}
