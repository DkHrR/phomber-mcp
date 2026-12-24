import type { McpServer, RegisteredTool } from "@modelcontextprotocol/server";
import {
  CompareReportVersionsInputSchema,
  CompareReportVersionsOutputSchema,
  compareReportVersions,
} from "../domain/diff-service.js";
import type { AppDependencies } from "../server/compose.js";
import {
  registerReadOnlyTool,
  type ToolRegistry,
  type ToolRegistrationEnvironment,
} from "../server/register-tool.js";

export const COMPARE_REPORT_VERSIONS_TOOL_NAME = "compare_report_versions";

export function registerCompareReportVersionsTool(
  server: McpServer,
  registry: ToolRegistry,
  env: ToolRegistrationEnvironment<AppDependencies>,
): RegisteredTool {
  return registerReadOnlyTool(server, registry, env, {
    name: COMPARE_REPORT_VERSIONS_TOOL_NAME,
    title: "Compare Report Versions",
    description:
      "Compare two versions belonging to the same saved PH0MBER report (either two historical revision hashes or a revision hash against the current investigation.json where revision_hash is omitted). Discover revision_hash values from get_report available_revisions.hashes. Cross-report comparisons are rejected. Verifies stored SHA-256 integrity of both versions, avoids key-order false diffs, distinguishes finding value changes from metadata and evidence-link changes, and returns paginated summaries. Newer findings are not automatically more accurate.",
    inputSchema: CompareReportVersionsInputSchema,
    outputSchema: CompareReportVersionsOutputSchema,
    handler: (input, context) =>
      compareReportVersions(
        context.deps.adapter,
        input,
        context.signal,
        context.deps.privacyPolicy,
      ),
  });
}
