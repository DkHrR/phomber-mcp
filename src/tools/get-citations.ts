import type { McpServer, RegisteredTool } from "@modelcontextprotocol/server";
import {
  GetCitationsInputSchema,
  GetCitationsOutputSchema,
  getCitations,
} from "../domain/citations-service.js";
import type { AppDependencies } from "../server/compose.js";
import {
  registerReadOnlyTool,
  type ToolRegistry,
  type ToolRegistrationEnvironment,
} from "../server/register-tool.js";

export const GET_CITATIONS_TOOL_NAME = "get_citations";

export function registerGetCitationsTool(
  server: McpServer,
  registry: ToolRegistry,
  env: ToolRegistrationEnvironment<AppDependencies>,
): RegisteredTool {
  return registerReadOnlyTool(server, registry, env, {
    name: GET_CITATIONS_TOOL_NAME,
    title: "Get Citations",
    description:
      "Trace recorded claims, article blocks, findings, timeline entries, connections, and portrait captions back to persisted evidence and source records with deterministic deduplicated citation references. Obtain report_id from list_reports/search_reports and optional finding_id/evidence_id from get_report/get_evidence. Distinguishes recorded_reference, exact_quote, and unsupported_or_unavailable links; never fetches external URLs, omits unsafe URL schemes, conservatively quarantines unresolved Crossref publications (unverified-publication-attribution), and never implies semantic entailment or factual truth. Synthesized citation_number values are ordered deterministically by source_id ASC.",
    inputSchema: GetCitationsInputSchema,
    outputSchema: GetCitationsOutputSchema,
    handler: (input, context) =>
      getCitations(context.deps.adapter, input, context.signal, context.deps.privacyPolicy),
  });
}
