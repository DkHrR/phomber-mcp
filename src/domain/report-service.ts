import { z } from "zod/v4";
import type { PhomberDataAdapter } from "../adapters/phomber-adapter.js";
import { ToolApplicationError } from "../errors/mcp-error-mapper.js";
import { WorkspaceError } from "../errors/workspace-error.js";
import {
  EPISTEMIC_NOTE,
  UNTRUSTED_CONTENT_NOTICE,
  sanitizeText,
  sanitizeUrl,
} from "../security/output-privacy.js";
import {
  PRIVACY_MODES,
  ToolReportIdSchema,
  createPrivacyPolicy,
  formatReportIdForOutput,
  resolveReportIdInput,
  type PrivacyPolicy,
} from "../security/privacy-policy.js";
import {
  PaginationMetaSchema,
  computeCursorBindingHash,
  paginateSlice,
} from "../utils/pagination.js";
import {
  ContentHashSchema,
  DepthSchema,
  InvestigationStatusSchema,
  type Investigation,
} from "./schemas/index.js";
import { TrustAssessmentSchema, assessFinding, deriveSubjectDisplayLabel } from "./trust.js";

export const DEFAULT_MAX_REPORTS_INSPECTED = 200;
export const MAX_REPORTS_INSPECTED = 500;
export const MAX_LISTED_REVISIONS = 20;

const ReportSortBySchema = z.enum([
  "updated_at",
  "created_at",
  "name",
  "source_count",
  "finding_count",
]);

export const ListReportsInputSchema = z
  .object({
    status: InvestigationStatusSchema.optional(),
    depth: DepthSchema.optional(),
    subject_type: z.string().trim().min(1).max(60).optional(),
    updated_after: z.string().datetime({ offset: true }).optional(),
    updated_before: z.string().datetime({ offset: true }).optional(),
    sort_by: ReportSortBySchema.default("updated_at"),
    sort_order: z.enum(["asc", "desc"]).default("desc"),
    limit: z.number().int().min(1).max(100).default(20),
    cursor: z.string().min(1).max(256).optional(),
    max_reports_inspected: z
      .number()
      .int()
      .min(1)
      .max(MAX_REPORTS_INSPECTED)
      .default(DEFAULT_MAX_REPORTS_INSPECTED),
  })
  .strict();

export type ListReportsInput = z.infer<typeof ListReportsInputSchema>;

export const ReportListItemSchema = z
  .object({
    report_id: ToolReportIdSchema,
    name: z.string(),
    subject_type: z.string().nullable(),
    status: InvestigationStatusSchema,
    depth: DepthSchema,
    created_at: z.string(),
    updated_at: z.string(),
    research_duration_ms: z.number().min(0).nullable(),
    counts: z
      .object({
        sources_ok: z.number().int().min(0),
        sources_total: z.number().int().min(0),
        findings: z.number().int().min(0),
        findings_pending_review: z.number().int().min(0),
        evidence: z.number().int().min(0),
        reviews: z.number().int().min(0),
        revisions: z.number().int().min(0),
      })
      .strict(),
    has_ai_article: z.boolean(),
    has_portrait: z.boolean(),
    warnings_count: z.number().int().min(0),
    trust_note: z.string(),
  })
  .strict();

export type ReportListItem = z.infer<typeof ReportListItemSchema>;

export const ListReportsOutputSchema = z
  .object({
    privacy_mode: z.enum(PRIVACY_MODES),
    reports: z.array(ReportListItemSchema),
    pagination: PaginationMetaSchema,
    skipped_corrupt_reports: z.number().int().min(0),
    scan_incomplete: z.boolean(),
    reports_not_inspected: z.number().int().min(0),
    redacted_count: z.number().int().min(0),
    untrusted_content_notice: z.string(),
    warnings: z.array(z.string()),
  })
  .strict();

export type ListReportsOutput = z.infer<typeof ListReportsOutputSchema>;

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

function normalizeStrictSubjectType(rawType: string | undefined): string | null {
  if (rawType === undefined) {
    return null;
  }
  const normalized = rawType.trim().toLowerCase();
  if (normalized === "person" || normalized === "organization") {
    return normalized;
  }
  return "other";
}

function buildReportListItem(
  realReportId: string,
  doc: Investigation,
  revisionCount: number,
  policy: PrivacyPolicy,
): { readonly item: ReportListItem; readonly redactedCount: number } {
  const outReportId = formatReportIdForOutput(policy, realReportId);
  const safeName = policy.omitReportNames
    ? { text: `Subject [${outReportId.slice(-8)}]`, redactedCount: 0, truncated: false }
    : sanitizeText(deriveSubjectDisplayLabel(doc), 120);
  const safeSubjectType = policy.omitReportNames
    ? normalizeStrictSubjectType(doc.input.subject.type) !== null
      ? {
          text: normalizeStrictSubjectType(doc.input.subject.type)!,
          redactedCount: 0,
          truncated: false,
        }
      : null
    : doc.input.subject.type !== undefined
      ? sanitizeText(doc.input.subject.type, 60)
      : null;

  let pendingReviews = 0;
  for (const finding of doc.findings) {
    if (assessFinding(doc, finding).review === "pending") {
      pendingReviews += 1;
    }
  }

  return {
    item: {
      report_id: outReportId,
      name: safeName.text,
      subject_type: safeSubjectType ? safeSubjectType.text : null,
      status: doc.status,
      depth: doc.depth,
      created_at: doc.created_at,
      updated_at: doc.updated_at,
      research_duration_ms: doc.research_timing?.duration_ms ?? null,
      counts: {
        sources_ok: doc.sources.filter((source) => source.status === "ok").length,
        sources_total: doc.sources.length,
        findings: doc.findings.length,
        findings_pending_review: pendingReviews,
        evidence: doc.evidence.length,
        reviews: (doc.reviews ?? []).length,
        revisions: revisionCount,
      },
      has_ai_article: doc.ai !== undefined,
      has_portrait: doc.portrait !== undefined,
      warnings_count: doc.warnings.length,
      trust_note: "Counts summarize retained records only and do not establish factual accuracy.",
    },
    redactedCount: safeName.redactedCount + (safeSubjectType?.redactedCount ?? 0),
  };
}

export async function listReports(
  adapter: PhomberDataAdapter,
  input: ListReportsInput,
  signal: AbortSignal,
  policy: PrivacyPolicy = createPrivacyPolicy("standard"),
): Promise<ListReportsOutput> {
  const afterMs = input.updated_after !== undefined ? Date.parse(input.updated_after) : undefined;
  const beforeMs =
    input.updated_before !== undefined ? Date.parse(input.updated_before) : undefined;

  if (afterMs !== undefined && beforeMs !== undefined && afterMs > beforeMs) {
    throw new ToolApplicationError(
      "INVALID_INPUT",
      "updated_after must not be later than updated_before.",
    );
  }

  const allIds = await adapter.listReportIds();
  const inspectedIds = allIds.slice(0, input.max_reports_inspected);
  const reportsNotInspected = allIds.length - inspectedIds.length;
  const scanIncomplete = reportsNotInspected > 0;

  const matched: ReportListItem[] = [];
  let skippedCorrupt = 0;
  let redactedCount = 0;

  const subjectTypeFilter = input.subject_type?.toLowerCase();

  for (const reportId of inspectedIds) {
    if (signal.aborted) {
      throw new ToolApplicationError("REQUEST_CANCELLED");
    }

    let doc: Investigation;
    try {
      const validated = await adapter.getInvestigation(reportId);
      doc = validated.document;
    } catch (error: unknown) {
      if (isSkippableReportError(error)) {
        skippedCorrupt += 1;
        continue;
      }
      throw error;
    }

    if (input.status !== undefined && doc.status !== input.status) {
      continue;
    }
    if (input.depth !== undefined && doc.depth !== input.depth) {
      continue;
    }
    if (subjectTypeFilter !== undefined) {
      const candidateType = policy.omitReportNames
        ? (normalizeStrictSubjectType(doc.input.subject.type) ?? "")
        : (doc.input.subject.type?.toLowerCase() ?? "");
      if (candidateType !== subjectTypeFilter) {
        continue;
      }
    }
    const updatedMs = Date.parse(doc.updated_at);
    if (afterMs !== undefined && (!Number.isFinite(updatedMs) || updatedMs < afterMs)) {
      continue;
    }
    if (beforeMs !== undefined && (!Number.isFinite(updatedMs) || updatedMs > beforeMs)) {
      continue;
    }

    let revisionCount = 0;
    try {
      revisionCount = (await adapter.listRevisionHashes(reportId)).length;
    } catch (error: unknown) {
      if (!isSkippableReportError(error)) {
        throw error;
      }
    }

    const built = buildReportListItem(reportId, doc, revisionCount, policy);
    matched.push(built.item);
    redactedCount += built.redactedCount;
  }

  const direction = input.sort_order === "asc" ? 1 : -1;
  matched.sort((a, b) => {
    let cmp = 0;
    switch (input.sort_by) {
      case "created_at":
        cmp = compareStrings(a.created_at, b.created_at);
        break;
      case "name":
        cmp = compareStrings(a.name.toLowerCase(), b.name.toLowerCase());
        break;
      case "source_count":
        cmp = a.counts.sources_total - b.counts.sources_total;
        break;
      case "finding_count":
        cmp = a.counts.findings - b.counts.findings;
        break;
      case "updated_at":
      default:
        cmp = compareStrings(a.updated_at, b.updated_at);
        break;
    }
    return cmp !== 0 ? cmp * direction : compareStrings(a.report_id, b.report_id);
  });

  const bindingHash = computeCursorBindingHash(
    "list_reports",
    {
      privacy_mode: policy.mode,
      status: input.status ?? null,
      depth: input.depth ?? null,
      subject_type: subjectTypeFilter ?? null,
      updated_after: input.updated_after ?? null,
      updated_before: input.updated_before ?? null,
      sort_by: input.sort_by,
      sort_order: input.sort_order,
      max_reports_inspected: input.max_reports_inspected,
    },
    policy.cursorKey,
  );

  const paginated = paginateSlice(matched, {
    limit: input.limit,
    cursor: input.cursor,
    bindingHash,
  });

  const warnings: string[] = [];
  if (skippedCorrupt > 0) {
    warnings.push(`${skippedCorrupt} unreadable or invalid report(s) were skipped.`);
  }
  if (scanIncomplete) {
    warnings.push(
      `Scan stopped at max_reports_inspected (${input.max_reports_inspected}); ${reportsNotInspected} report(s) were not inspected.`,
    );
  }

  return {
    privacy_mode: policy.mode,
    reports: [...paginated.items],
    pagination: paginated.pagination,
    skipped_corrupt_reports: skippedCorrupt,
    scan_incomplete: scanIncomplete,
    reports_not_inspected: reportsNotInspected,
    redacted_count: redactedCount,
    untrusted_content_notice: UNTRUSTED_CONTENT_NOTICE,
    warnings,
  };
}

const ReportSectionSchema = z.enum([
  "overview",
  "findings",
  "sources",
  "article_outline",
  "warnings",
  "plan",
]);

export const GetReportInputSchema = z
  .object({
    report_id: ToolReportIdSchema,
    revision_hash: ContentHashSchema.optional(),
    sections: z
      .array(ReportSectionSchema)
      .min(1)
      .max(6)
      .default(["overview", "findings", "sources", "article_outline", "warnings"]),
    findings_limit: z.number().int().min(1).max(100).default(25),
    sources_limit: z.number().int().min(1).max(100).default(25),
  })
  .strict();

export type GetReportInput = z.infer<typeof GetReportInputSchema>;

export const GetReportOutputSchema = z
  .object({
    privacy_mode: z.enum(PRIVACY_MODES),
    report_id: ToolReportIdSchema,
    content_hash: ContentHashSchema,
    is_historical_revision: z.boolean(),
    integrity: z
      .object({
        algorithm: z.literal("sha256-canonical-json"),
        hash_verified: z.boolean().nullable(),
        note: z.string(),
      })
      .strict(),
    available_revisions: z
      .object({
        total: z.number().int().min(0),
        returned: z.number().int().min(0),
        hashes: z.array(ContentHashSchema),
        truncated: z.boolean(),
        integrity_verified_on_list: z.literal(false),
      })
      .strict(),
    overview: z
      .object({
        name: z.string(),
        subject_type: z.string().nullable(),
        status: InvestigationStatusSchema,
        depth: DepthSchema,
        created_at: z.string(),
        updated_at: z.string(),
        summary: z.string(),
        summary_truncated: z.boolean(),
        has_portrait: z.boolean(),
        has_ai_article: z.boolean(),
        research_duration_ms: z.number().min(0).nullable(),
        counts: z
          .object({
            findings: z.number().int().min(0),
            sources_ok: z.number().int().min(0),
            sources_total: z.number().int().min(0),
            evidence: z.number().int().min(0),
            connections: z.number().int().min(0),
            timeline: z.number().int().min(0),
            reviews: z.number().int().min(0),
            revisions: z.number().int().min(0),
          })
          .strict(),
      })
      .strict()
      .optional(),
    findings: z
      .array(
        z
          .object({
            id: z.string(),
            category: z.string(),
            field: z.string(),
            value: z.string(),
            value_truncated: z.boolean(),
            status: z.string(),
            identity: z.string(),
            source_ids: z.array(z.string()),
            confidence_score: z.number().nullable(),
            assessment: TrustAssessmentSchema,
            trust_boundary: z.enum(["untrusted_external_data", "investigator_input"]),
          })
          .strict(),
      )
      .optional(),
    findings_truncated: z.boolean().optional(),
    sources: z
      .array(
        z
          .object({
            id: z.string(),
            adapter: z.string(),
            url: z.string().nullable(),
            final_url: z.string().nullable(),
            retrieved_at: z.string(),
            status: z.enum(["ok", "unavailable", "unsupported"]),
            cached: z.boolean(),
            snapshot_available: z.boolean(),
            snapshot_hash: ContentHashSchema.nullable(),
            unsafe_url_omitted: z.boolean(),
            sensitive_url_omitted: z.boolean(),
          })
          .strict(),
      )
      .optional(),
    sources_truncated: z.boolean().optional(),
    article_outline: z
      .object({
        model: z.string(),
        status: z.enum(["complete", "partial"]),
        sections: z.array(
          z
            .object({
              title: z.string(),
              block_count: z.number().int().min(0),
            })
            .strict(),
        ),
        limitations: z.array(z.string()),
        trust_boundary: z.literal("untrusted_ai_synthesis"),
      })
      .strict()
      .nullable()
      .optional(),
    warnings: z.array(z.string()).optional(),
    plan: z.array(z.string()).optional(),
    limitations: z.array(z.string()),
    redacted_count: z.number().int().min(0),
    untrusted_content_notice: z.string(),
    next_tools: z.array(z.string()),
  })
  .strict();

export type GetReportOutput = z.infer<typeof GetReportOutputSchema>;

export async function getReportSummary(
  adapter: PhomberDataAdapter,
  input: GetReportInput,
  signal: AbortSignal,
  policy: PrivacyPolicy = createPrivacyPolicy("standard"),
): Promise<GetReportOutput> {
  if (signal.aborted) {
    throw new ToolApplicationError("REQUEST_CANCELLED");
  }

  const realReportId = resolveReportIdInput(policy, input.report_id);
  const outReportId = formatReportIdForOutput(policy, realReportId);

  let doc: Investigation;
  let loadedHash: string;
  let isHistorical = false;

  if (input.revision_hash !== undefined) {
    const rev = await adapter.getRevision(realReportId, input.revision_hash);
    doc = rev.document;
    loadedHash = rev.revisionHash;
    isHistorical = true;
  } else {
    const inv = await adapter.getInvestigation(realReportId);
    doc = inv.document;
    loadedHash = inv.contentHash;
  }

  const allRevisions = await adapter.listRevisionHashes(realReportId);
  if (signal.aborted) {
    throw new ToolApplicationError("REQUEST_CANCELLED");
  }
  const listedHashes = allRevisions.slice(0, MAX_LISTED_REVISIONS);
  const included = new Set(input.sections);
  let redactedCount = 0;

  const safeAiLimitations: string[] = [];
  if (doc.ai !== undefined && !policy.omitFreeTextSections) {
    for (const item of doc.ai.limitations.slice(0, 10)) {
      const safe = sanitizeText(item, 300);
      redactedCount += safe.redactedCount;
      safeAiLimitations.push(safe.text);
    }
  }
  const limitations: string[] = [EPISTEMIC_NOTE, ...safeAiLimitations];

  const result: GetReportOutput = {
    privacy_mode: policy.mode,
    report_id: outReportId,
    content_hash: loadedHash,
    is_historical_revision: isHistorical,
    integrity: {
      algorithm: "sha256-canonical-json",
      hash_verified: isHistorical ? true : null,
      note: isHistorical
        ? "Revision SHA-256 matched its stored content hash; this verifies retention consistency only."
        : "Computed over current investigation.json; no expected filename digest exists for the live file.",
    },
    available_revisions: {
      total: allRevisions.length,
      returned: listedHashes.length,
      hashes: [...listedHashes],
      truncated: allRevisions.length > listedHashes.length,
      integrity_verified_on_list: false,
    },
    limitations,
    redacted_count: 0,
    untrusted_content_notice: UNTRUSTED_CONTENT_NOTICE,
    next_tools: ["get_evidence", "get_citations", "compare_report_versions"],
  };

  if (included.has("overview")) {
    const safeName = policy.omitReportNames
      ? { text: `Subject [${outReportId.slice(-8)}]`, redactedCount: 0, truncated: false }
      : sanitizeText(deriveSubjectDisplayLabel(doc), 120);
    const strictType = normalizeStrictSubjectType(doc.input.subject.type);
    const safeType = policy.omitReportNames
      ? strictType !== null
        ? { text: strictType, redactedCount: 0, truncated: false }
        : null
      : doc.input.subject.type !== undefined
        ? sanitizeText(doc.input.subject.type, 60)
        : null;
    const safeSummary = policy.omitFreeTextSections
      ? { text: "[omitted in strict mode]", redactedCount: 0, truncated: false }
      : sanitizeText(doc.summary, policy.maxSummaryChars);
    redactedCount +=
      safeName.redactedCount + (safeType?.redactedCount ?? 0) + safeSummary.redactedCount;

    result.overview = {
      name: safeName.text,
      subject_type: safeType ? safeType.text : null,
      status: doc.status,
      depth: doc.depth,
      created_at: doc.created_at,
      updated_at: doc.updated_at,
      summary: safeSummary.text,
      summary_truncated: safeSummary.truncated,
      has_portrait: doc.portrait !== undefined,
      has_ai_article: doc.ai !== undefined,
      research_duration_ms: doc.research_timing?.duration_ms ?? null,
      counts: {
        findings: doc.findings.length,
        sources_ok: doc.sources.filter((source) => source.status === "ok").length,
        sources_total: doc.sources.length,
        evidence: doc.evidence.length,
        connections: doc.connections.length,
        timeline: doc.timeline.length,
        reviews: (doc.reviews ?? []).length,
        revisions: allRevisions.length,
      },
    };
  }

  if (included.has("findings")) {
    const projectedFindings = doc.findings.slice(0, input.findings_limit).map((finding) => {
      const safeValue = policy.omitFindingValues
        ? { text: "[redacted in strict mode]", redactedCount: 0, truncated: false }
        : sanitizeText(finding.value, policy.maxFindingValueChars);
      redactedCount += safeValue.redactedCount;
      return {
        id: finding.id,
        category: finding.category,
        field: finding.field,
        value: safeValue.text,
        value_truncated: safeValue.truncated,
        status: finding.status,
        identity: finding.identity,
        source_ids: [...finding.source_ids],
        confidence_score: finding.confidence.score,
        assessment: assessFinding(doc, finding),
        trust_boundary:
          finding.identity === "provided" || finding.status === "user-provided"
            ? ("investigator_input" as const)
            : ("untrusted_external_data" as const),
      };
    });
    result.findings = projectedFindings;
    result.findings_truncated = doc.findings.length > input.findings_limit;
  }

  if (included.has("sources")) {
    const projectedSources = doc.sources.slice(0, input.sources_limit).map((source) => {
      const safeUrl = sanitizeUrl(source.url, { originOnly: policy.originOnlyUrls });
      const safeFinalUrl =
        source.final_url !== undefined
          ? sanitizeUrl(source.final_url, { originOnly: policy.originOnlyUrls })
          : null;
      redactedCount += safeUrl.redactedCount + (safeFinalUrl?.redactedCount ?? 0);
      return {
        id: source.id,
        adapter: source.adapter,
        url: safeUrl.url,
        final_url: safeFinalUrl ? safeFinalUrl.url : null,
        retrieved_at: source.retrieved_at,
        status: source.status,
        cached: source.cached === true,
        snapshot_available: source.snapshot_hash !== undefined,
        snapshot_hash: source.snapshot_hash ?? null,
        unsafe_url_omitted: safeUrl.unsafeScheme || safeFinalUrl?.unsafeScheme === true,
        sensitive_url_omitted: safeUrl.sensitiveOmitted || safeFinalUrl?.sensitiveOmitted === true,
      };
    });
    result.sources = projectedSources;
    result.sources_truncated = doc.sources.length > input.sources_limit;
  }

  if (included.has("article_outline")) {
    if (doc.ai === undefined) {
      result.article_outline = null;
    } else {
      const outlineSections = doc.ai.sections.map((section, sectionIndex) => {
        const safeTitle = policy.omitFreeTextSections
          ? { text: `Section ${sectionIndex + 1}`, redactedCount: 0, truncated: false }
          : sanitizeText(section.title, 200);
        redactedCount += safeTitle.redactedCount;
        return {
          title: safeTitle.text,
          block_count:
            section.blocks !== undefined
              ? section.blocks.length
              : (section.paragraphs?.length ?? 0),
        };
      });
      const safeLimitations = policy.omitFreeTextSections ? [] : [...safeAiLimitations];
      result.article_outline = {
        model: doc.ai.model,
        status: doc.ai.status,
        sections: outlineSections,
        limitations: safeLimitations,
        trust_boundary: "untrusted_ai_synthesis",
      };
    }
  }

  if (included.has("warnings")) {
    result.warnings = policy.omitFreeTextSections
      ? []
      : doc.warnings.slice(0, 20).map((warning) => {
          const safe = sanitizeText(warning, 300);
          redactedCount += safe.redactedCount;
          return safe.text;
        });
  }

  if (included.has("plan")) {
    result.plan = policy.omitFreeTextSections
      ? []
      : doc.plan.slice(0, 20).map((step) => {
          const safe = sanitizeText(step, 200);
          redactedCount += safe.redactedCount;
          return safe.text;
        });
  }

  result.redacted_count = redactedCount;
  return result;
}
