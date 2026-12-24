import { z } from "zod/v4";
import type { PhomberDataAdapter } from "../adapters/phomber-adapter.js";
import { ToolApplicationError } from "../errors/mcp-error-mapper.js";
import { WorkspaceError } from "../errors/workspace-error.js";
import { UNTRUSTED_CONTENT_NOTICE, sanitizeText, sanitizeUrl } from "../security/output-privacy.js";
import {
  PRIVACY_MODES,
  ToolReportIdSchema,
  createPrivacyPolicy,
  formatReportIdForOutput,
  type PrivacyPolicy,
} from "../security/privacy-policy.js";
import {
  PaginationMetaSchema,
  computeCursorBindingHash,
  paginateSlice,
} from "../utils/pagination.js";
import { DepthSchema, InvestigationStatusSchema, type Investigation } from "./schemas/index.js";
import {
  deriveSubjectDisplayLabel,
  evaluateEvidenceArticleEligibility,
  evaluateFindingArticleEligibility,
  type TrustAssessment,
} from "./trust.js";

export const MAX_SEARCH_QUERY_LENGTH = 512;
export const MAX_SEARCH_TERMS = 30;
export const DEFAULT_SEARCH_MAX_REPORTS_INSPECTED = 50;
export const MAX_SEARCH_REPORTS_INSPECTED = 200;
const MAX_SNIPPET_CHARS = 200;

export const SearchScopeSchema = z.enum(["subject", "findings", "evidence", "article", "sources"]);
export type SearchScope = z.infer<typeof SearchScopeSchema>;

export const SearchReportsInputSchema = z
  .object({
    query: z.string().trim().min(1).max(MAX_SEARCH_QUERY_LENGTH),
    match_mode: z.enum(["all_terms", "any_term"]).default("all_terms"),
    scopes: z.array(SearchScopeSchema).min(1).max(5).default(["subject", "findings", "article"]),
    status: InvestigationStatusSchema.optional(),
    depth: DepthSchema.optional(),
    exclude_rejected: z.boolean().default(true),
    max_snippets_per_report: z.number().int().min(0).max(5).default(2),
    max_reports_inspected: z
      .number()
      .int()
      .min(1)
      .max(MAX_SEARCH_REPORTS_INSPECTED)
      .default(DEFAULT_SEARCH_MAX_REPORTS_INSPECTED),
    limit: z.number().int().min(1).max(50).default(10),
    cursor: z.string().min(1).max(256).optional(),
  })
  .strict();

export type SearchReportsInput = z.infer<typeof SearchReportsInputSchema>;

export const SearchSnippetSchema = z
  .object({
    scope: SearchScopeSchema,
    ref_id: z.string().nullable(),
    text: z.string(),
    truncated: z.boolean(),
    trust_boundary: z.enum([
      "untrusted_external_data",
      "untrusted_ai_synthesis",
      "investigator_input",
    ]),
  })
  .strict();

export const SearchResultItemSchema = z
  .object({
    report_id: ToolReportIdSchema,
    name: z.string(),
    status: InvestigationStatusSchema,
    depth: DepthSchema,
    updated_at: z.string(),
    score: z.number().min(0),
    matched_scopes: z.array(SearchScopeSchema),
    snippets: z.array(SearchSnippetSchema),
  })
  .strict();

export const SearchReportsOutputSchema = z
  .object({
    privacy_mode: z.enum(PRIVACY_MODES),
    engine: z.literal("in-memory-literal"),
    query_terms: z.array(z.string()),
    results: z.array(SearchResultItemSchema),
    pagination: PaginationMetaSchema,
    excluded_quarantined_matches: z.number().int().min(0),
    skipped_corrupt_reports: z.number().int().min(0),
    reports_inspected: z.number().int().min(0),
    reports_not_inspected: z.number().int().min(0),
    partial_results: z.boolean(),
    redacted_count: z.number().int().min(0),
    untrusted_content_notice: z.string(),
    warnings: z.array(z.string()),
  })
  .strict();

export type SearchReportsOutput = z.infer<typeof SearchReportsOutputSchema>;

const SCOPE_WEIGHTS: Readonly<Record<SearchScope, number>> = {
  subject: 2.0,
  findings: 1.5,
  article: 1.0,
  evidence: 1.0,
  sources: 0.5,
};

interface SearchableUnit {
  readonly scope: SearchScope;
  readonly refId: string | null;
  readonly text: string;
  readonly normalized: string;
  readonly trustBoundary:
    "untrusted_external_data" | "untrusted_ai_synthesis" | "investigator_input";
  readonly quarantined: boolean;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isSkippableReportError(error: unknown): boolean {
  if (!(error instanceof WorkspaceError)) {
    return false;
  }
  return (
    error.code === "INVALID_JSON" ||
    error.code === "INVALID_ENCODING" ||
    error.code === "UNSUPPORTED_SCHEMA_VERSION" ||
    error.code === "SCHEMA_VALIDATION_FAILED" ||
    error.code === "REPORT_ID_MISMATCH" ||
    error.code === "DOCUMENT_TOO_COMPLEX" ||
    error.code === "INVALID_DOCUMENT_STRUCTURE" ||
    error.code === "FILE_TOO_LARGE" ||
    error.code === "UNSAFE_FILE_TYPE" ||
    error.code === "PATH_NOT_ALLOWED" ||
    error.code === "REPORT_NOT_FOUND"
  );
}

export function tokenizeSearchQuery(rawQuery: string): readonly string[] {
  const normalized = rawQuery.normalize("NFKC").toLowerCase();
  const tokens = [...new Set(normalized.split(/\s+/).filter((token) => token.length > 0))];
  if (tokens.length === 0 || tokens.length > MAX_SEARCH_TERMS) {
    throw new ToolApplicationError(
      "INVALID_INPUT",
      `Search query must contain between 1 and ${MAX_SEARCH_TERMS} whitespace-separated terms.`,
    );
  }
  return tokens;
}

const REDACTION_MARKER_PATTERN =
  /\[(?:(?:private key|data url|token|email|phone|path)\s+)?redacted\]/gi;

function collectSearchableUnits(
  doc: Investigation,
  enabledScopes: ReadonlySet<SearchScope>,
  policy: PrivacyPolicy,
): readonly SearchableUnit[] {
  const units: SearchableUnit[] = [];
  const findingsById = new Map(doc.findings.map((finding) => [finding.id, finding]));
  const evidenceById = new Map(doc.evidence.map((entry) => [entry.id, entry]));
  const assessmentCache = new Map<string, TrustAssessment>();

  const pushUnit = (
    scope: SearchScope,
    refId: string | null,
    rawText: string,
    trustBoundary: SearchableUnit["trustBoundary"],
    quarantined: boolean,
  ): void => {
    // Sanitize BEFORE indexing so secrets/PII cannot match, rank, or act as search oracles.
    const sanitized = sanitizeText(rawText);
    if (sanitized.text.length === 0) return;
    const matchable = sanitized.text
      .replace(REDACTION_MARKER_PATTERN, " ")
      .normalize("NFKC")
      .toLowerCase()
      .trim();
    if (matchable.length === 0) return;
    units.push({
      scope,
      refId,
      text: sanitized.text,
      normalized: matchable,
      trustBoundary,
      quarantined,
    });
  };

  if (enabledScopes.has("subject")) {
    const s = doc.input.subject;
    const fields: readonly (string | undefined)[] = [
      s.name,
      s.preferred_name,
      s.location,
      s.biography,
      s.professional?.company,
      ...(s.aliases ?? []),
      ...(s.usernames ?? []),
      ...(s.domains ?? []),
      ...(s.websites ?? []),
      ...(s.professional?.companies ?? []),
    ];
    for (const value of fields) {
      if (value !== undefined) {
        pushUnit("subject", null, value, "investigator_input", false);
      }
    }
  }

  if (enabledScopes.has("findings")) {
    for (const finding of doc.findings) {
      const check = evaluateFindingArticleEligibility(doc, finding, assessmentCache);
      pushUnit(
        "findings",
        finding.id,
        `${finding.field}: ${finding.value}`,
        finding.identity === "provided" || finding.status === "user-provided"
          ? "investigator_input"
          : "untrusted_external_data",
        !check.eligible,
      );
    }
  }

  if (enabledScopes.has("evidence")) {
    for (const entry of doc.evidence) {
      const check = evaluateEvidenceArticleEligibility(doc, entry, findingsById, assessmentCache);
      pushUnit("evidence", entry.id, entry.excerpt, "untrusted_external_data", !check.eligible);
    }
  }

  if (enabledScopes.has("article") && doc.ai !== undefined) {
    doc.ai.sections.forEach((section, sIdx) => {
      if (section.blocks !== undefined) {
        section.blocks.forEach((block, bIdx) => {
          const ref = `article:${sIdx}:${bIdx}`;
          if (block.type === "paragraph" || block.type === "quote") {
            const quarantined = block.evidence_ids.some((id) => {
              const ev = evidenceById.get(id);
              return (
                ev !== undefined &&
                !evaluateEvidenceArticleEligibility(doc, ev, findingsById, assessmentCache).eligible
              );
            });
            pushUnit("article", ref, block.text, "untrusted_ai_synthesis", quarantined);
          } else if (block.type === "subheading") {
            pushUnit("article", ref, block.title, "untrusted_ai_synthesis", false);
          } else if (block.type === "list") {
            block.items.forEach((item, iIdx) => {
              const quarantined = item.evidence_ids.some((id) => {
                const ev = evidenceById.get(id);
                return (
                  ev !== undefined &&
                  !evaluateEvidenceArticleEligibility(doc, ev, findingsById, assessmentCache)
                    .eligible
                );
              });
              pushUnit(
                "article",
                `${ref}:${iIdx}`,
                item.text,
                "untrusted_ai_synthesis",
                quarantined,
              );
            });
          } else if (block.type === "table") {
            block.rows.forEach((row, rIdx) => {
              const quarantined = row.evidence_ids.some((id) => {
                const ev = evidenceById.get(id);
                return (
                  ev !== undefined &&
                  !evaluateEvidenceArticleEligibility(doc, ev, findingsById, assessmentCache)
                    .eligible
                );
              });
              pushUnit(
                "article",
                `${ref}:${rIdx}`,
                row.cells.join(" | "),
                "untrusted_ai_synthesis",
                quarantined,
              );
            });
          }
        });
      } else if (section.paragraphs !== undefined) {
        section.paragraphs.forEach((paragraph, pIdx) => {
          const quarantined = paragraph.evidence_ids.some((id) => {
            const ev = evidenceById.get(id);
            return (
              ev !== undefined &&
              !evaluateEvidenceArticleEligibility(doc, ev, findingsById, assessmentCache).eligible
            );
          });
          pushUnit(
            "article",
            `article:${sIdx}:p${pIdx}`,
            paragraph.text,
            "untrusted_ai_synthesis",
            quarantined,
          );
        });
      }
    });
  }

  if (enabledScopes.has("sources")) {
    for (const source of doc.sources) {
      const safeUrl = sanitizeUrl(source.url, { originOnly: policy.originOnlyUrls });
      pushUnit(
        "sources",
        source.id,
        safeUrl.url ? `${source.adapter} ${safeUrl.url}` : source.adapter,
        "untrusted_external_data",
        false,
      );
    }
  }

  return units;
}

export async function searchReports(
  adapter: PhomberDataAdapter,
  input: SearchReportsInput,
  signal: AbortSignal,
  policy: PrivacyPolicy = createPrivacyPolicy("standard"),
): Promise<SearchReportsOutput> {
  const queryTerms = tokenizeSearchQuery(input.query);
  const enabledScopes = new Set<SearchScope>(input.scopes);
  const allIds = await adapter.listReportIds();
  const inspectedIds = allIds.slice(0, input.max_reports_inspected);
  const reportsNotInspected = allIds.length - inspectedIds.length;
  const partialResults = reportsNotInspected > 0;

  let excludedQuarantinedMatches = 0;
  let skippedCorruptReports = 0;
  let redactedCount = 0;

  const echoedQueryTerms: string[] = [];
  if (!policy.suppressQueryTermsEcho) {
    for (const term of queryTerms) {
      const safeTerm = sanitizeText(term);
      redactedCount += safeTerm.redactedCount;
      echoedQueryTerms.push(safeTerm.text);
    }
  }

  interface ScoredHit {
    readonly item: z.infer<typeof SearchResultItemSchema>;
  }
  const scoredHits: ScoredHit[] = [];

  for (const reportId of inspectedIds) {
    if (signal.aborted) {
      throw new ToolApplicationError("REQUEST_CANCELLED");
    }

    let doc: Investigation;
    try {
      doc = (await adapter.getInvestigation(reportId)).document;
    } catch (error: unknown) {
      if (isSkippableReportError(error)) {
        skippedCorruptReports += 1;
        continue;
      }
      throw error;
    }

    if (input.status !== undefined && doc.status !== input.status) continue;
    if (input.depth !== undefined && doc.depth !== input.depth) continue;

    const units = collectSearchableUnits(doc, enabledScopes, policy);
    const matchedTerms = new Set<string>();
    const matchedScopes = new Set<SearchScope>();
    const matchingUnits: { readonly unit: SearchableUnit; readonly termHits: number }[] = [];
    let score = 0;

    for (const unit of units) {
      const hits = queryTerms.filter((term) => unit.normalized.includes(term));
      if (hits.length === 0) continue;

      if (input.exclude_rejected && unit.quarantined) {
        excludedQuarantinedMatches += 1;
        continue;
      }

      for (const term of hits) matchedTerms.add(term);
      matchedScopes.add(unit.scope);
      score += hits.length * SCOPE_WEIGHTS[unit.scope];
      matchingUnits.push({ unit, termHits: hits.length });
    }

    const passesMode =
      input.match_mode === "all_terms"
        ? matchedTerms.size === queryTerms.length
        : matchedTerms.size > 0;
    if (!passesMode) continue;

    // Bonus for matching every requested term inside the report.
    if (matchedTerms.size === queryTerms.length) {
      score += 1.0;
    }

    matchingUnits.sort((a, b) => {
      if (b.termHits !== a.termHits) return b.termHits - a.termHits;
      return SCOPE_WEIGHTS[b.unit.scope] - SCOPE_WEIGHTS[a.unit.scope];
    });

    const snippets = policy.omitSnippets
      ? []
      : matchingUnits.slice(0, input.max_snippets_per_report).map(({ unit }) => {
          const safe = sanitizeText(unit.text, Math.min(MAX_SNIPPET_CHARS, policy.maxSnippetChars));
          redactedCount += safe.redactedCount;
          return {
            scope: unit.scope,
            ref_id: unit.refId,
            text: safe.text,
            truncated: safe.truncated,
            trust_boundary: unit.trustBoundary,
          };
        });

    const outReportId = formatReportIdForOutput(policy, reportId);
    const safeName = policy.omitReportNames
      ? { text: `Subject [${outReportId.slice(-8)}]`, redactedCount: 0, truncated: false }
      : sanitizeText(deriveSubjectDisplayLabel(doc), 120);
    redactedCount += safeName.redactedCount;

    scoredHits.push({
      item: {
        report_id: outReportId,
        name: safeName.text,
        status: doc.status,
        depth: doc.depth,
        updated_at: doc.updated_at,
        score: Math.round(score * 100) / 100,
        matched_scopes: [...matchedScopes].sort(compareStrings),
        snippets,
      },
    });
  }

  scoredHits.sort((a, b) => {
    if (b.item.score !== a.item.score) return b.item.score - a.item.score;
    const dateCmp = compareStrings(b.item.updated_at, a.item.updated_at);
    return dateCmp !== 0 ? dateCmp : compareStrings(a.item.report_id, b.item.report_id);
  });

  const bindingHash = computeCursorBindingHash(
    "search_reports",
    {
      privacy_mode: policy.mode,
      terms: queryTerms,
      match_mode: input.match_mode,
      scopes: [...enabledScopes].sort(compareStrings),
      status: input.status ?? null,
      depth: input.depth ?? null,
      exclude_rejected: input.exclude_rejected,
      max_snippets_per_report: input.max_snippets_per_report,
      max_reports_inspected: input.max_reports_inspected,
    },
    policy.cursorKey,
  );

  const paginated = paginateSlice(
    scoredHits.map((entry) => entry.item),
    { limit: input.limit, cursor: input.cursor, bindingHash },
  );

  const warnings: string[] = [];
  if (skippedCorruptReports > 0) {
    warnings.push(`${skippedCorruptReports} unreadable or invalid report(s) were skipped.`);
  }
  if (partialResults) {
    warnings.push(
      `Search inspected ${inspectedIds.length} of ${allIds.length} report(s); raise max_reports_inspected (max ${MAX_SEARCH_REPORTS_INSPECTED}) to broaden coverage.`,
    );
  }

  return {
    privacy_mode: policy.mode,
    engine: "in-memory-literal",
    query_terms: echoedQueryTerms,
    results: [...paginated.items],
    pagination: paginated.pagination,
    excluded_quarantined_matches: excludedQuarantinedMatches,
    skipped_corrupt_reports: skippedCorruptReports,
    reports_inspected: inspectedIds.length,
    reports_not_inspected: reportsNotInspected,
    partial_results: partialResults,
    redacted_count: redactedCount,
    untrusted_content_notice: UNTRUSTED_CONTENT_NOTICE,
    warnings,
  };
}
