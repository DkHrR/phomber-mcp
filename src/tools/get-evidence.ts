import type { McpServer, RegisteredTool } from "@modelcontextprotocol/server";
import {
  GetEvidenceInputSchema,
  GetEvidenceOutputSchema,
  getEvidence,
} from "../domain/evidence-service.js";
import type { AppDependencies } from "../server/compose.js";
import {
  registerReadOnlyTool,
  type ToolRegistry,
  type ToolRegistrationEnvironment,
} from "../server/register-tool.js";

export const GET_EVIDENCE_TOOL_NAME = "get_evidence";

export function registerGetEvidenceTool(
  server: McpServer,
  registry: ToolRegistry,
  env: ToolRegistrationEnvironment<AppDependencies>,
): RegisteredTool {
  return registerReadOnlyTool(server, registry, env, {
    name: GET_EVIDENCE_TOOL_NAME,
    title: "Get Evidence",
    description:
      "Inspect paginated evidence excerpts joined with their parent finding, source metadata, observation timestamps, and review/attribution status for a saved PH0MBER report (or historical revision_hash). Obtain report_id from list_reports/search_reports and optional finding_id from get_report. Preserves conflicting, rejected, different-identity, and stale-review states without promoting weak evidence into facts. Does not return raw snapshot payloads. Pass pagination.next_cursor back with identical filters for more items.",
    inputSchema: GetEvidenceInputSchema,
    outputSchema: GetEvidenceOutputSchema,
    handler: (input, context) =>
      getEvidence(context.deps.adapter, input, context.signal, context.deps.privacyPolicy),
  });
}
