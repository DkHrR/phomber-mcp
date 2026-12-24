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
import { contentHash } from "./integrity.js";
import { ContentHashSchema, type Evidence, type Source } from "./schemas/index.js";
import {
  evaluateEvidenceArticleEligibility,
  evaluateFindingArticleEligibility,
  type TrustAssessment,
} from "./trust.js";

const CitationOriginSchema = z.enum([
  "all",
  "article",
  "finding",
  "timeline",
  "connection",
  "portrait",
]);

const CitationRecordOriginSchema = z.enum([
  "article",
  "finding",
  "timeline",
  "connection",
  "portrait",
]);

export const GetCitationsInputSchema = z
  .object({
    report_id: ToolReportIdSchema,
    revision_hash: ContentHashSchema.optional(),
    origin: CitationOriginSchema.default("all"),
    finding_id: z.string().min(1).max(128).optional(),
    evidence_id: z.string().min(1).max(128).optional(),
    source_id: z.string().min(1).max(128).optional(),
    include_quarantined: z.boolean().default(false),
    limit: z.number().int().min(1).max(100).default(25),
    cursor: z.string().min(1).max(256).optional(),
  })
  .strict();

export type GetCitationsInput = z.infer<typeof GetCitationsInputSchema>;

export const CitationSourceSchema = z
  .object({
    citation_number: z.number().int().min(1),
    source_id: z.string(),
    adapter: z.string(),
    url: z.string().nullable(),
    final_url: z.string().nullable(),
    retrieved_at: z.string(),
    status: z.enum(["ok", "unavailable", "unsupported"]),
    snapshot_hash: ContentHashSchema.nullable(),
    reference_count: z.number().int().min(0),
    unsafe_url_omitted: z.boolean(),
    sensitive_url_omitted: z.boolean(),
  })
  .strict();

export const CitationItemSchema = z
  .object({
    citation_id: z.string(),
    origin: CitationRecordOriginSchema,
    location: z.string(),
    claim_preview: z.string(),
    claim_truncated: z.boolean(),
    evidence_ids: z.array(z.string()),
    source_ids: z.array(z.string()),
    citation_numbers: z.array(z.number().int().min(1)),
    support_kind: z.enum(["recorded_reference", "exact_quote", "unsupported_or_unavailable"]),
    eligible_for_article: z.boolean(),
    quarantine_reason: z.string().nullable(),
    quote_exact_match: z.boolean().nullable(),
    trust_boundary: z.enum([
      "untrusted_external_data",
      "untrusted_ai_synthesis",
      "investigator_input",
    ]),
  })
  .strict();

export const GetCitationsOutputSchema = z
  .object({
    privacy_mode: z.enum(PRIVACY_MODES),
    report_id: ToolReportIdSchema,
    content_hash: ContentHashSchema,
    is_historical_revision: z.boolean(),
    sources: z.array(CitationSourceSchema),
    citations: z.array(CitationItemSchema),
    quarantined_count: z.number().int().min(0),
    orphan_evidence_ids: z.array(z.string()),
    orphan_evidence_count: z.number().int().min(0),
    identifier_note: z.string(),
    pagination: PaginationMetaSchema,
    redacted_count: z.number().int().min(0),
    integrity_note: z.string(),
    untrusted_content_notice: z.string(),
  })
  .strict();

export type GetCitationsOutput = z.infer<typeof GetCitationsOutputSchema>;

interface RawCitation {
  readonly origin: z.infer<typeof CitationRecordOriginSchema>;
  readonly location: string;
  readonly rawPreview: string;
  readonly findingIds: readonly string[];
  readonly evidenceIds: readonly string[];
  readonly sourceIds: readonly string[];
  readonly quoteExactMatch: boolean | null;
  readonly trustBoundary:
    "untrusted_external_data" | "untrusted_ai_synthesis" | "investigator_input";
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function uniqueSorted(values: readonly string[]): readonly string[] {
  return [...new Set(values)].sort(compareStrings);
}

export async function getCitations(
  adapter: PhomberDataAdapter,
  input: GetCitationsInput,
  signal: AbortSignal,
  policy: PrivacyPolicy = createPrivacyPolicy("standard"),
): Promise<GetCitationsOutput> {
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

  const sourcesById = new Map<string, Source>(doc.sources.map((source) => [source.id, source]));
  const evidenceById = new Map<string, Evidence>(doc.evidence.map((entry) => [entry.id, entry]));
  const findingsById = new Map(doc.findings.map((finding) => [finding.id, finding]));
  const assessmentCache = new Map<string, TrustAssessment>();

  // Deterministic 1-based numbering ordered by persisted source_id ASC.
  const orderedSourceIds = [...sourcesById.keys()].sort(compareStrings);
  const citationNumberBySourceId = new Map<string, number>();
  orderedSourceIds.forEach((sourceId, index) => {
    citationNumberBySourceId.set(sourceId, index + 1);
  });

  const articleCitedEvidenceIds = new Set<string>();
  const rawCitations: RawCitation[] = [];

  if (doc.ai !== undefined) {
    doc.ai.sections.forEach((section, sectionIndex) => {
      if (section.blocks !== undefined) {
        section.blocks.forEach((block, blockIndex) => {
          const baseLoc = `article.sections[${sectionIndex}].blocks[${blockIndex}]`;
          if (block.type === "paragraph" || block.type === "quote") {
            const evIds = uniqueSorted(block.evidence_ids);
            evIds.forEach((id) => articleCitedEvidenceIds.add(id));
            const findingIds = uniqueSorted(
              evIds
                .map((id) => evidenceById.get(id)?.finding_id)
                .filter((id): id is string => id !== undefined),
            );
            const srcIds = uniqueSorted(
              evIds
                .map((id) => evidenceById.get(id)?.source_id)
                .filter((id): id is string => id !== undefined),
            );
            const exactQuote =
              block.type === "quote"
                ? evIds.some((id) => evidenceById.get(id)?.excerpt.includes(block.text) === true)
                : null;
            rawCitations.push({
              origin: "article",
              location: baseLoc,
              rawPreview: block.text,
              findingIds,
              evidenceIds: evIds,
              sourceIds: srcIds,
              quoteExactMatch: exactQuote,
              trustBoundary: "untrusted_ai_synthesis",
            });
          } else if (block.type === "list") {
            block.items.forEach((item, itemIndex) => {
              const evIds = uniqueSorted(item.evidence_ids);
              evIds.forEach((id) => articleCitedEvidenceIds.add(id));
              rawCitations.push({
                origin: "article",
                location: `${baseLoc}.items[${itemIndex}]`,
                rawPreview: item.text,
                findingIds: uniqueSorted(
                  evIds
                    .map((id) => evidenceById.get(id)?.finding_id)
                    .filter((id): id is string => id !== undefined),
                ),
                evidenceIds: evIds,
                sourceIds: uniqueSorted(
                  evIds
                    .map((id) => evidenceById.get(id)?.source_id)
                    .filter((id): id is string => id !== undefined),
                ),
                quoteExactMatch: null,
                trustBoundary: "untrusted_ai_synthesis",
              });
            });
          } else if (block.type === "table") {
            block.rows.forEach((row, rowIndex) => {
              const evIds = uniqueSorted(row.evidence_ids);
              evIds.forEach((id) => articleCitedEvidenceIds.add(id));
              rawCitations.push({
                origin: "article",
                location: `${baseLoc}.rows[${rowIndex}]`,
                rawPreview: row.cells.join(" | "),
                findingIds: uniqueSorted(
                  evIds
                    .map((id) => evidenceById.get(id)?.finding_id)
                    .filter((id): id is string => id !== undefined),
                ),
                evidenceIds: evIds,
                sourceIds: uniqueSorted(
                  evIds
                    .map((id) => evidenceById.get(id)?.source_id)
                    .filter((id): id is string => id !== undefined),
                ),
                quoteExactMatch: null,
                trustBoundary: "untrusted_ai_synthesis",
              });
            });
          }
        });
      } else if (section.paragraphs !== undefined) {
        section.paragraphs.forEach((paragraph, paragraphIndex) => {
          const evIds = uniqueSorted(paragraph.evidence_ids);
          evIds.forEach((id) => articleCitedEvidenceIds.add(id));
          rawCitations.push({
            origin: "article",
            location: `article.sections[${sectionIndex}].paragraphs[${paragraphIndex}]`,
            rawPreview: paragraph.text,
            findingIds: uniqueSorted(
              evIds
                .map((id) => evidenceById.get(id)?.finding_id)
                .filter((id): id is string => id !== undefined),
            ),
            evidenceIds: evIds,
            sourceIds: uniqueSorted(
              evIds
                .map((id) => evidenceById.get(id)?.source_id)
                .filter((id): id is string => id !== undefined),
            ),
            quoteExactMatch: null,
            trustBoundary: "untrusted_ai_synthesis",
          });
        });
      }
    });
  }

  for (const finding of doc.findings) {
    const linkedEvidenceIds = uniqueSorted(
      doc.evidence.filter((entry) => entry.finding_id === finding.id).map((entry) => entry.id),
    );
    rawCitations.push({
      origin: "finding",
      location: `finding:${finding.id}`,
      rawPreview: `${finding.field}: ${finding.value}`,
      findingIds: [finding.id],
      evidenceIds: linkedEvidenceIds,
      sourceIds: uniqueSorted(finding.source_ids),
      quoteExactMatch: null,
      trustBoundary:
        finding.identity === "provided" || finding.status === "user-provided"
          ? "investigator_input"
          : "untrusted_external_data",
    });
  }

  doc.timeline.forEach((entry, index) => {
    rawCitations.push({
      origin: "timeline",
      location: `timeline[${index}]`,
      rawPreview: entry.title,
      findingIds: [],
      evidenceIds: [],
      sourceIds: uniqueSorted(entry.source_ids),
      quoteExactMatch: null,
      trustBoundary: "untrusted_external_data",
    });
  });

  doc.connections.forEach((entry, index) => {
    rawCitations.push({
      origin: "connection",
      location: `connections[${index}]`,
      rawPreview: `${entry.name} (${entry.relationship})`,
      findingIds: [],
      evidenceIds: [],
      sourceIds: uniqueSorted(entry.source_ids),
      quoteExactMatch: null,
      trustBoundary: "untrusted_external_data",
    });
  });

  if (doc.portrait !== undefined) {
    rawCitations.push({
      origin: "portrait",
      location: "portrait",
      rawPreview: doc.portrait.caption,
      findingIds: [],
      evidenceIds: [],
      sourceIds: [doc.portrait.source_id],
      quoteExactMatch: null,
      trustBoundary: "untrusted_external_data",
    });
  }

  // Deduplicate equivalent references while preserving deterministic order.
  let redactedCount = 0;
  let quarantinedCount = 0;
  const dedupKeys = new Set<string>();
  const refCounts = new Map<string, number>();

  interface BuiltCitation {
    readonly item: z.infer<typeof CitationItemSchema>;
    readonly findingIds: readonly string[];
  }
  const built: BuiltCitation[] = [];

  for (const raw of rawCitations) {
    const fullSanitized = sanitizeText(raw.rawPreview);
    const safePreview = sanitizeText(raw.rawPreview, 300);
    const dedupKey = contentHash({
      origin: raw.origin,
      findingIds: raw.findingIds,
      evidenceIds: raw.evidenceIds,
      sourceIds: raw.sourceIds,
      preview: fullSanitized.text,
    });
    if (dedupKeys.has(dedupKey)) {
      continue;
    }
    dedupKeys.add(dedupKey);

    let eligible = true;
    let quarantineReason: string | null = null;
    // A finding may have a source and a current review but no evidence rows.
    if (raw.origin === "finding" && raw.evidenceIds.length === 0) {
      const check = evaluateFindingArticleEligibility(
        doc,
        findingsById.get(raw.findingIds[0]!),
        assessmentCache,
      );
      eligible = check.eligible;
      quarantineReason = check.reason;
    }
    for (const evId of raw.evidenceIds) {
      const evidence = evidenceById.get(evId);
      if (evidence === undefined) {
        eligible = false;
        quarantineReason = "missing-evidence";
        break;
      }
      const check = evaluateEvidenceArticleEligibility(
        doc,
        evidence,
        findingsById,
        assessmentCache,
      );
      if (!check.eligible) {
        eligible = false;
        quarantineReason = check.reason;
        break;
      }
    }

    const hasOkSource =
      raw.sourceIds.length > 0 && raw.sourceIds.every((id) => sourcesById.get(id)?.status === "ok");
    const supportKind: "recorded_reference" | "exact_quote" | "unsupported_or_unavailable" =
      !eligible || !hasOkSource
        ? "unsupported_or_unavailable"
        : raw.quoteExactMatch === true
          ? "exact_quote"
          : "recorded_reference";

    const citationNumbers = raw.sourceIds
      .map((id) => citationNumberBySourceId.get(id))
      .filter((num): num is number => num !== undefined);

    if (input.origin !== "all" && raw.origin !== input.origin) {
      continue;
    }
    if (input.finding_id !== undefined && !raw.findingIds.includes(input.finding_id)) {
      continue;
    }
    if (input.evidence_id !== undefined && !raw.evidenceIds.includes(input.evidence_id)) {
      continue;
    }
    if (input.source_id !== undefined && !raw.sourceIds.includes(input.source_id)) {
      continue;
    }
    if (!eligible) {
      quarantinedCount += 1;
    }
    if (!input.include_quarantined && !eligible) {
      continue;
    }

    const outputPreview = policy.omitClaimPreviews
      ? { text: "[restricted in strict mode]", redactedCount: 0, truncated: false }
      : safePreview;
    redactedCount += outputPreview.redactedCount;
    for (const srcId of raw.sourceIds) {
      refCounts.set(srcId, (refCounts.get(srcId) ?? 0) + 1);
    }

    const citationId = `cit_${contentHash({
      origin: raw.origin,
      location: raw.location,
      evidence_ids: raw.evidenceIds,
      source_ids: raw.sourceIds,
    }).slice(0, 16)}`;

    built.push({
      findingIds: raw.findingIds,
      item: {
        citation_id: citationId,
        origin: raw.origin,
        location: raw.location,
        claim_preview: outputPreview.text,
        claim_truncated: outputPreview.truncated,
        evidence_ids: [...raw.evidenceIds],
        source_ids: [...raw.sourceIds],
        citation_numbers: citationNumbers,
        support_kind: supportKind,
        eligible_for_article: eligible,
        quarantine_reason: quarantineReason,
        quote_exact_match: raw.quoteExactMatch,
        trust_boundary: raw.trustBoundary,
      },
    });
  }

  built.sort((a, b) => {
    const originCmp = compareStrings(a.item.origin, b.item.origin);
    if (originCmp !== 0) return originCmp;
    const locCmp = compareStrings(a.item.location, b.item.location);
    return locCmp !== 0 ? locCmp : compareStrings(a.item.citation_id, b.item.citation_id);
  });

  const bindingHash = computeCursorBindingHash(
    "get_citations",
    {
      privacy_mode: policy.mode,
      report_id: realReportId,
      revision_hash: input.revision_hash ?? null,
      origin: input.origin,
      finding_id: input.finding_id ?? null,
      evidence_id: input.evidence_id ?? null,
      source_id: input.source_id ?? null,
      include_quarantined: input.include_quarantined,
    },
    policy.cursorKey,
  );

  const paginated = paginateSlice(
    built.map((entry) => entry.item),
    { limit: input.limit, cursor: input.cursor, bindingHash },
  );

  // Include only sources referenced on the current page to keep responses bounded.
  const pageSourceIds = uniqueSorted(paginated.items.flatMap((entry) => entry.source_ids));
  const sources = pageSourceIds
    .map((srcId) => {
      const source = sourcesById.get(srcId);
      const num = citationNumberBySourceId.get(srcId);
      if (source === undefined || num === undefined) {
        return undefined;
      }
      const safeUrl = sanitizeUrl(source.url, { originOnly: policy.originOnlyUrls });
      const safeFinalUrl =
        source.final_url !== undefined
          ? sanitizeUrl(source.final_url, { originOnly: policy.originOnlyUrls })
          : null;
      redactedCount += safeUrl.redactedCount + (safeFinalUrl?.redactedCount ?? 0);
      return {
        citation_number: num,
        source_id: source.id,
        adapter: source.adapter,
        url: safeUrl.url,
        final_url: safeFinalUrl ? safeFinalUrl.url : null,
        retrieved_at: source.retrieved_at,
        status: source.status,
        snapshot_hash: source.snapshot_hash ?? null,
        reference_count: refCounts.get(srcId) ?? 0,
        unsafe_url_omitted: safeUrl.unsafeScheme || safeFinalUrl?.unsafeScheme === true,
        sensitive_url_omitted: safeUrl.sensitiveOmitted || safeFinalUrl?.sensitiveOmitted === true,
      };
    })
    .filter((entry): entry is z.infer<typeof CitationSourceSchema> => entry !== undefined);

  const orphanIds = doc.evidence
    .map((entry) => entry.id)
    .filter((id) => !articleCitedEvidenceIds.has(id))
    .sort(compareStrings);

  return {
    privacy_mode: policy.mode,
    report_id: outReportId,
    content_hash: loadedHash,
    is_historical_revision: isHistorical,
    sources,
    citations: [...paginated.items],
    quarantined_count: quarantinedCount,
    orphan_evidence_ids: orphanIds.slice(0, 50),
    orphan_evidence_count: orphanIds.length,
    identifier_note:
      "Upstream PH0MBER assigns HTML footnote numbers dynamically. citation_number is synthesized deterministically by source_id ASC, and citation_id is a SHA-256 prefix over origin, location, and sorted IDs. Crossref publication items are conservatively quarantined (unverified-publication-attribution) unless matched and accepted.",
    pagination: paginated.pagination,
    redacted_count: redactedCount,
    integrity_note: EPISTEMIC_NOTE,
    untrusted_content_notice: UNTRUSTED_CONTENT_NOTICE,
  };
}
