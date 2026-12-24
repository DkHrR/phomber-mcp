import { z } from "zod/v4";
import type { PhomberDataAdapter } from "../adapters/phomber-adapter.js";
import { ToolApplicationError } from "../errors/mcp-error-mapper.js";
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
import { ContentHashSchema } from "./schemas/index.js";
import { TrustAssessmentSchema, assessFinding, type TrustAssessment } from "./trust.js";

export const GetEvidenceInputSchema = z
  .object({
    report_id: ToolReportIdSchema,
    revision_hash: ContentHashSchema.optional(),
    finding_id: z.string().min(1).max(128).optional(),
    source_id: z.string().min(1).max(128).optional(),
    evidence_id: z.string().min(1).max(128).optional(),
    evidence_ids: z.array(z.string().min(1).max(128)).min(1).max(100).optional(),
    adapter: z.string().min(1).max(60).optional(),
    category: z.string().min(1).max(80).optional(),
    review_status: z.enum(["pending", "accepted", "rejected", "needs-review"]).optional(),
    identity_status: z.enum(["unresolved", "supplied-resource", "matched", "different"]).optional(),
    stale_reviews_only: z.boolean().default(false),
    max_excerpt_chars: z.number().int().min(100).max(2000).default(800),
    limit: z.number().int().min(1).max(50).default(20),
    cursor: z.string().min(1).max(256).optional(),
  })
  .strict();

export type GetEvidenceInput = z.infer<typeof GetEvidenceInputSchema>;

export const EvidenceItemSchema = z
  .object({
    evidence_id: z.string(),
    finding_id: z.string(),
    source_id: z.string(),
    retrieved_at: z.string(),
    excerpt: z.string(),
    excerpt_truncated: z.boolean(),
    finding: z
      .object({
        id: z.string(),
        category: z.string(),
        field: z.string(),
        value: z.string(),
        value_truncated: z.boolean(),
        status: z.string(),
        identity: z.string(),
        confidence_score: z.number().nullable(),
        assessment: TrustAssessmentSchema,
      })
      .strict(),
    source: z
      .object({
        id: z.string(),
        adapter: z.string(),
        url: z.string().nullable(),
        status: z.enum(["ok", "unavailable", "unsupported"]),
        retrieved_at: z.string(),
        cached: z.boolean(),
        snapshot_hash: ContentHashSchema.nullable(),
        snapshot_available: z.boolean(),
        unsafe_url_omitted: z.boolean(),
        sensitive_url_omitted: z.boolean(),
      })
      .strict(),
    trust_boundary: z.enum(["untrusted_external_data", "investigator_input"]),
  })
  .strict();

export type EvidenceItem = z.infer<typeof EvidenceItemSchema>;

export const GetEvidenceOutputSchema = z
  .object({
    privacy_mode: z.enum(PRIVACY_MODES),
    report_id: ToolReportIdSchema,
    content_hash: ContentHashSchema,
    is_historical_revision: z.boolean(),
    items: z.array(EvidenceItemSchema),
    pagination: PaginationMetaSchema,
    redacted_count: z.number().int().min(0),
    integrity_note: z.string(),
    untrusted_content_notice: z.string(),
  })
  .strict();

export type GetEvidenceOutput = z.infer<typeof GetEvidenceOutputSchema>;

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export async function getEvidence(
  adapter: PhomberDataAdapter,
  input: GetEvidenceInput,
  signal: AbortSignal,
  policy: PrivacyPolicy = createPrivacyPolicy("standard"),
): Promise<GetEvidenceOutput> {
  if (signal.aborted) {
    throw new ToolApplicationError("REQUEST_CANCELLED");
  }

  const realReportId = resolveReportIdInput(policy, input.report_id);
  const outReportId = formatReportIdForOutput(policy, realReportId);

  const loaded =
    input.revision_hash !== undefined
      ? await adapter.getRevision(realReportId, input.revision_hash)
      : await adapter.getInvestigation(realReportId);
  if (signal.aborted) {
    throw new ToolApplicationError("REQUEST_CANCELLED");
  }
  const doc = loaded.document;
  const loadedHash = "revisionHash" in loaded ? loaded.revisionHash : loaded.contentHash;
  const isHistorical = input.revision_hash !== undefined;

  const findingsById = new Map(doc.findings.map((finding) => [finding.id, finding]));
  const sourcesById = new Map(doc.sources.map((source) => [source.id, source]));
  const assessmentCache = new Map<string, TrustAssessment>();

  const selectedIds = new Set<string>();
  if (input.evidence_id !== undefined) {
    selectedIds.add(input.evidence_id);
  }
  if (input.evidence_ids !== undefined) {
    for (const id of input.evidence_ids) {
      selectedIds.add(id);
    }
  }
  const hasIdFilter = selectedIds.size > 0;

  const matched = [];
  for (const record of doc.evidence) {
    if (hasIdFilter && !selectedIds.has(record.id)) {
      continue;
    }
    if (input.finding_id !== undefined && record.finding_id !== input.finding_id) {
      continue;
    }
    if (input.source_id !== undefined && record.source_id !== input.source_id) {
      continue;
    }

    const finding = findingsById.get(record.finding_id);
    const source = sourcesById.get(record.source_id);
    if (finding === undefined || source === undefined) {
      continue;
    }

    if (input.adapter !== undefined && source.adapter !== input.adapter) {
      continue;
    }
    if (input.category !== undefined && finding.category !== input.category) {
      continue;
    }

    let assessment = assessmentCache.get(finding.id);
    if (assessment === undefined) {
      assessment = assessFinding(doc, finding);
      assessmentCache.set(finding.id, assessment);
    }

    if (input.review_status !== undefined && assessment.review !== input.review_status) {
      continue;
    }
    if (input.identity_status !== undefined && assessment.identity !== input.identity_status) {
      continue;
    }
    if (input.stale_reviews_only && assessment.stale_reviews === 0) {
      continue;
    }

    matched.push({ record, finding, source, assessment });
  }

  matched.sort((a, b) => {
    const dateCmp = compareStrings(b.record.retrieved_at, a.record.retrieved_at);
    return dateCmp !== 0 ? dateCmp : compareStrings(a.record.id, b.record.id);
  });

  const bindingHash = computeCursorBindingHash(
    "get_evidence",
    {
      privacy_mode: policy.mode,
      report_id: realReportId,
      revision_hash: input.revision_hash ?? null,
      finding_id: input.finding_id ?? null,
      source_id: input.source_id ?? null,
      evidence_ids: hasIdFilter ? [...selectedIds].sort(compareStrings) : null,
      adapter: input.adapter ?? null,
      category: input.category ?? null,
      review_status: input.review_status ?? null,
      identity_status: input.identity_status ?? null,
      stale_reviews_only: input.stale_reviews_only,
      max_excerpt_chars: input.max_excerpt_chars,
    },
    policy.cursorKey,
  );

  const paginated = paginateSlice(matched, {
    limit: input.limit,
    cursor: input.cursor,
    bindingHash,
  });

  let redactedCount = 0;
  const items: EvidenceItem[] = paginated.items.map(({ record, finding, source, assessment }) => {
    const safeExcerpt = policy.omitExcerpts
      ? { text: "[restricted in strict mode]", redactedCount: 0, truncated: false }
      : sanitizeText(record.excerpt, Math.min(input.max_excerpt_chars, policy.maxExcerptChars));
    const safeValue = policy.omitFindingValues
      ? { text: "[redacted in strict mode]", redactedCount: 0, truncated: false }
      : sanitizeText(finding.value, policy.maxFindingValueChars);
    const safeUrl = sanitizeUrl(source.url, { originOnly: policy.originOnlyUrls });
    redactedCount += safeExcerpt.redactedCount + safeValue.redactedCount + safeUrl.redactedCount;

    return {
      evidence_id: record.id,
      finding_id: record.finding_id,
      source_id: record.source_id,
      retrieved_at: record.retrieved_at,
      excerpt: safeExcerpt.text,
      excerpt_truncated: safeExcerpt.truncated,
      finding: {
        id: finding.id,
        category: finding.category,
        field: finding.field,
        value: safeValue.text,
        value_truncated: safeValue.truncated,
        status: finding.status,
        identity: finding.identity,
        confidence_score: finding.confidence.score,
        assessment,
      },
      source: {
        id: source.id,
        adapter: source.adapter,
        url: safeUrl.url,
        status: source.status,
        retrieved_at: source.retrieved_at,
        cached: source.cached === true,
        snapshot_hash: source.snapshot_hash ?? null,
        snapshot_available: source.snapshot_hash !== undefined,
        unsafe_url_omitted: safeUrl.unsafeScheme,
        sensitive_url_omitted: safeUrl.sensitiveOmitted,
      },
      trust_boundary:
        finding.identity === "provided" || finding.status === "user-provided"
          ? "investigator_input"
          : "untrusted_external_data",
    };
  });

  return {
    privacy_mode: policy.mode,
    report_id: outReportId,
    content_hash: loadedHash,
    is_historical_revision: isHistorical,
    items,
    pagination: paginated.pagination,
    redacted_count: redactedCount,
    integrity_note: EPISTEMIC_NOTE,
    untrusted_content_notice: UNTRUSTED_CONTENT_NOTICE,
  };
}
