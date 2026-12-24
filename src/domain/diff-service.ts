import { z } from "zod/v4";
import type { PhomberDataAdapter } from "../adapters/phomber-adapter.js";
import { ToolApplicationError } from "../errors/mcp-error-mapper.js";
import { UNTRUSTED_CONTENT_NOTICE, sanitizeText } from "../security/output-privacy.js";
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
import { canonicalJSON } from "./integrity.js";
import { ContentHashSchema, type Finding, type Investigation } from "./schemas/index.js";
import { assessFinding } from "./trust.js";

const VersionRefSchema = z
  .object({
    report_id: ToolReportIdSchema,
    revision_hash: ContentHashSchema.optional(),
  })
  .strict();

const DiffDimensionSchema = z.enum([
  "findings",
  "sources",
  "evidence",
  "reviews",
  "status",
  "input",
  "article",
]);

export const CompareReportVersionsInputSchema = z
  .object({
    before: VersionRefSchema,
    after: VersionRefSchema,
    dimensions: z
      .array(DiffDimensionSchema)
      .min(1)
      .max(7)
      .default(["findings", "sources", "evidence", "reviews", "status", "input", "article"]),
    include_values: z.boolean().default(true),
    limit: z.number().int().min(1).max(100).default(25),
    cursor: z.string().min(1).max(256).optional(),
  })
  .strict();

export type CompareReportVersionsInput = z.infer<typeof CompareReportVersionsInputSchema>;

const ChangeEntrySchema = z
  .object({
    dimension: DiffDimensionSchema,
    change_type: z.enum(["added", "removed", "changed"]),
    key: z.string(),
    summary: z.string(),
    changed_aspects: z.array(z.string()).optional(),
    before_summary: z.string().nullable().optional(),
    after_summary: z.string().nullable().optional(),
  })
  .strict();

export type ChangeEntry = z.infer<typeof ChangeEntrySchema>;

export const CompareReportVersionsOutputSchema = z
  .object({
    privacy_mode: z.enum(PRIVACY_MODES),
    report_id: ToolReportIdSchema,
    before: z
      .object({
        revision_hash: ContentHashSchema,
        is_historical_revision: z.boolean(),
        updated_at: z.string(),
        status: z.string(),
      })
      .strict(),
    after: z
      .object({
        revision_hash: ContentHashSchema,
        is_historical_revision: z.boolean(),
        updated_at: z.string(),
        status: z.string(),
      })
      .strict(),
    summary: z
      .object({
        findings: z
          .object({
            added: z.number().int().min(0),
            removed: z.number().int().min(0),
            changed: z.number().int().min(0),
            unchanged: z.number().int().min(0),
          })
          .strict(),
        sources: z
          .object({
            added: z.number().int().min(0),
            removed: z.number().int().min(0),
            changed: z.number().int().min(0),
          })
          .strict(),
        evidence: z
          .object({
            added: z.number().int().min(0),
            removed: z.number().int().min(0),
            changed: z.number().int().min(0),
          })
          .strict(),
        reviews: z
          .object({
            added: z.number().int().min(0),
            removed: z.number().int().min(0),
            newly_stale: z.number().int().min(0),
          })
          .strict(),
        status_changed: z.boolean(),
        input_changed: z.boolean(),
        article_changed: z.boolean(),
      })
      .strict(),
    changes: z.array(ChangeEntrySchema),
    pagination: PaginationMetaSchema,
    redacted_count: z.number().int().min(0),
    epistemic_note: z.string(),
    untrusted_content_notice: z.string(),
  })
  .strict();

export type CompareReportVersionsOutput = z.infer<typeof CompareReportVersionsOutputSchema>;

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function summarizeFindingValue(finding: Finding): { text: string; redactedCount: number } {
  const safe = sanitizeText(
    `${finding.field}: ${finding.value} [status=${finding.status}, identity=${finding.identity}]`,
    240,
  );
  return { text: safe.text, redactedCount: safe.redactedCount };
}

function linkedEvidenceCanonical(inv: Investigation, finding: Finding): string {
  const evidence = inv.evidence
    .filter((entry) => entry.finding_id === finding.id)
    .sort((a, b) => compareStrings(a.id, b.id));
  const sourceIds = [...finding.source_ids].sort(compareStrings);
  return canonicalJSON({ sourceIds, evidence });
}

async function loadVersion(
  adapter: PhomberDataAdapter,
  realReportId: string,
  revisionHash: string | undefined,
): Promise<{
  readonly doc: Investigation;
  readonly hash: string;
  readonly isHistorical: boolean;
}> {
  if (revisionHash !== undefined) {
    const rev = await adapter.getRevision(realReportId, revisionHash);
    return { doc: rev.document, hash: rev.revisionHash, isHistorical: true };
  }
  const inv = await adapter.getInvestigation(realReportId);
  return { doc: inv.document, hash: inv.contentHash, isHistorical: false };
}

export async function compareReportVersions(
  adapter: PhomberDataAdapter,
  input: CompareReportVersionsInput,
  signal: AbortSignal,
  policy: PrivacyPolicy = createPrivacyPolicy("standard"),
): Promise<CompareReportVersionsOutput> {
  if (signal.aborted) {
    throw new ToolApplicationError("REQUEST_CANCELLED");
  }

  const beforeRealId = resolveReportIdInput(policy, input.before.report_id);
  const afterRealId = resolveReportIdInput(policy, input.after.report_id);

  // Cross-report comparisons are intentionally prohibited.
  if (beforeRealId !== afterRealId) {
    throw new ToolApplicationError(
      "INVALID_INPUT",
      "Cross-report comparisons are not supported. Both versions must reference the same report_id.",
    );
  }

  const reportId = beforeRealId;
  const outReportId = formatReportIdForOutput(policy, reportId);
  const before = await loadVersion(adapter, reportId, input.before.revision_hash);
  if (signal.aborted) {
    throw new ToolApplicationError("REQUEST_CANCELLED");
  }
  const after = await loadVersion(adapter, reportId, input.after.revision_hash);
  if (signal.aborted) {
    throw new ToolApplicationError("REQUEST_CANCELLED");
  }

  const includeValues = input.include_values && !policy.omitFindingValues;

  const dims = new Set(input.dimensions);
  const changes: ChangeEntry[] = [];
  let redactedCount = 0;

  const summary = {
    findings: { added: 0, removed: 0, changed: 0, unchanged: 0 },
    sources: { added: 0, removed: 0, changed: 0 },
    evidence: { added: 0, removed: 0, changed: 0 },
    reviews: { added: 0, removed: 0, newly_stale: 0 },
    status_changed: before.doc.status !== after.doc.status,
    input_changed: canonicalJSON(before.doc.input) !== canonicalJSON(after.doc.input),
    article_changed: canonicalJSON(before.doc.ai ?? null) !== canonicalJSON(after.doc.ai ?? null),
  };

  // Identical canonical digests guarantee zero semantic differences across every dimension.
  const identical = before.hash === after.hash;

  if (!identical) {
    if (dims.has("status") && summary.status_changed) {
      changes.push({
        dimension: "status",
        change_type: "changed",
        key: "status",
        summary: `Investigation status changed from ${before.doc.status} to ${after.doc.status}.`,
        ...(includeValues
          ? { before_summary: before.doc.status, after_summary: after.doc.status }
          : {}),
      });
    }

    if (dims.has("input") && summary.input_changed) {
      changes.push({
        dimension: "input",
        change_type: "changed",
        key: "input",
        summary: "Subject input or research options changed (raw input omitted for privacy).",
      });
    }

    if (dims.has("article") && summary.article_changed) {
      const beforeSections = before.doc.ai?.sections.length ?? 0;
      const afterSections = after.doc.ai?.sections.length ?? 0;
      changes.push({
        dimension: "article",
        change_type: "changed",
        key: "article",
        summary: `AI article changed (${beforeSections} -> ${afterSections} sections).`,
      });
    }

    // Findings diff (distinguishes value changes vs metadata vs evidence associations).
    const beforeFindings = new Map(before.doc.findings.map((f) => [f.id, f]));
    const afterFindings = new Map(after.doc.findings.map((f) => [f.id, f]));
    const allFindingIds = [...new Set([...beforeFindings.keys(), ...afterFindings.keys()])].sort(
      compareStrings,
    );

    for (const id of allFindingIds) {
      const bf = beforeFindings.get(id);
      const af = afterFindings.get(id);

      if (bf === undefined && af !== undefined) {
        summary.findings.added += 1;
        if (dims.has("findings")) {
          const safeField = sanitizeText(af.field, 60).text;
          if (includeValues) {
            const afterVal = summarizeFindingValue(af);
            redactedCount += afterVal.redactedCount;
            changes.push({
              dimension: "findings",
              change_type: "added",
              key: id,
              summary: `Added finding for field "${safeField}".`,
              before_summary: null,
              after_summary: afterVal.text,
            });
          } else {
            changes.push({
              dimension: "findings",
              change_type: "added",
              key: id,
              summary: `Added finding for field "${safeField}".`,
            });
          }
        }
      } else if (bf !== undefined && af === undefined) {
        summary.findings.removed += 1;
        if (dims.has("findings")) {
          const safeField = sanitizeText(bf.field, 60).text;
          if (includeValues) {
            const beforeVal = summarizeFindingValue(bf);
            redactedCount += beforeVal.redactedCount;
            changes.push({
              dimension: "findings",
              change_type: "removed",
              key: id,
              summary: `Removed finding for field "${safeField}".`,
              before_summary: beforeVal.text,
              after_summary: null,
            });
          } else {
            changes.push({
              dimension: "findings",
              change_type: "removed",
              key: id,
              summary: `Removed finding for field "${safeField}".`,
            });
          }
        }
      } else if (bf !== undefined && af !== undefined) {
        const valueChanged = bf.value !== af.value;
        const metadataChanged =
          canonicalJSON({
            category: bf.category,
            field: bf.field,
            status: bf.status,
            identity: bf.identity,
            confidence: bf.confidence,
          }) !==
          canonicalJSON({
            category: af.category,
            field: af.field,
            status: af.status,
            identity: af.identity,
            confidence: af.confidence,
          });
        const evidenceChanged =
          linkedEvidenceCanonical(before.doc, bf) !== linkedEvidenceCanonical(after.doc, af);

        if (!valueChanged && !metadataChanged && !evidenceChanged) {
          summary.findings.unchanged += 1;
        } else {
          summary.findings.changed += 1;
          if (dims.has("findings")) {
            const aspects: string[] = [];
            if (valueChanged) aspects.push("value_changed");
            if (metadataChanged) aspects.push("metadata_changed");
            if (evidenceChanged) aspects.push("evidence_changed");
            const safeField = sanitizeText(af.field, 60).text;

            if (includeValues) {
              const beforeVal = summarizeFindingValue(bf);
              const afterVal = summarizeFindingValue(af);
              redactedCount += beforeVal.redactedCount + afterVal.redactedCount;
              changes.push({
                dimension: "findings",
                change_type: "changed",
                key: id,
                summary: `Updated finding for field "${safeField}" (${aspects.join(", ")}).`,
                changed_aspects: aspects,
                before_summary: beforeVal.text,
                after_summary: afterVal.text,
              });
            } else {
              changes.push({
                dimension: "findings",
                change_type: "changed",
                key: id,
                summary: `Updated finding for field "${safeField}" (${aspects.join(", ")}).`,
                changed_aspects: aspects,
              });
            }
          }
        }
      }
    }

    // Sources diff.
    const beforeSources = new Map(before.doc.sources.map((s) => [s.id, s]));
    const afterSources = new Map(after.doc.sources.map((s) => [s.id, s]));
    const allSourceIds = [...new Set([...beforeSources.keys(), ...afterSources.keys()])].sort(
      compareStrings,
    );
    for (const id of allSourceIds) {
      const bs = beforeSources.get(id);
      const as = afterSources.get(id);
      if (bs === undefined && as !== undefined) {
        summary.sources.added += 1;
        if (dims.has("sources")) {
          changes.push({
            dimension: "sources",
            change_type: "added",
            key: id,
            summary: `Added source (${as.adapter}, status=${as.status}).`,
          });
        }
      } else if (bs !== undefined && as === undefined) {
        summary.sources.removed += 1;
        if (dims.has("sources")) {
          changes.push({
            dimension: "sources",
            change_type: "removed",
            key: id,
            summary: `Removed source (${bs.adapter}, status=${bs.status}).`,
          });
        }
      } else if (bs !== undefined && as !== undefined && canonicalJSON(bs) !== canonicalJSON(as)) {
        summary.sources.changed += 1;
        if (dims.has("sources")) {
          changes.push({
            dimension: "sources",
            change_type: "changed",
            key: id,
            summary: `Updated source (${as.adapter}, status=${bs.status} -> ${as.status}).`,
          });
        }
      }
    }

    // Evidence diff.
    const beforeEv = new Map(before.doc.evidence.map((e) => [e.id, e]));
    const afterEv = new Map(after.doc.evidence.map((e) => [e.id, e]));
    const allEvIds = [...new Set([...beforeEv.keys(), ...afterEv.keys()])].sort(compareStrings);
    for (const id of allEvIds) {
      const be = beforeEv.get(id);
      const ae = afterEv.get(id);
      if (be === undefined && ae !== undefined) {
        summary.evidence.added += 1;
        if (dims.has("evidence")) {
          changes.push({
            dimension: "evidence",
            change_type: "added",
            key: id,
            summary: `Added evidence linked to finding ${ae.finding_id}.`,
          });
        }
      } else if (be !== undefined && ae === undefined) {
        summary.evidence.removed += 1;
        if (dims.has("evidence")) {
          changes.push({
            dimension: "evidence",
            change_type: "removed",
            key: id,
            summary: `Removed evidence linked to finding ${be.finding_id}.`,
          });
        }
      } else if (be !== undefined && ae !== undefined && canonicalJSON(be) !== canonicalJSON(ae)) {
        summary.evidence.changed += 1;
        if (dims.has("evidence")) {
          changes.push({
            dimension: "evidence",
            change_type: "changed",
            key: id,
            summary: `Updated evidence record linked to finding ${ae.finding_id}.`,
          });
        }
      }
    }

    // Reviews diff and newly stale review count.
    const beforeReviews = new Map((before.doc.reviews ?? []).map((r) => [r.id, r]));
    const afterReviews = new Map((after.doc.reviews ?? []).map((r) => [r.id, r]));
    for (const id of [...afterReviews.keys()].sort(compareStrings)) {
      const ar = afterReviews.get(id)!;
      if (!beforeReviews.has(id)) {
        summary.reviews.added += 1;
        if (dims.has("reviews")) {
          changes.push({
            dimension: "reviews",
            change_type: "added",
            key: id,
            summary: `Added review decision (${ar.decision}, identity=${ar.identity}).`,
          });
        }
      }
    }
    for (const id of [...beforeReviews.keys()].sort(compareStrings)) {
      if (!afterReviews.has(id)) {
        summary.reviews.removed += 1;
        if (dims.has("reviews")) {
          changes.push({
            dimension: "reviews",
            change_type: "removed",
            key: id,
            summary: "Removed prior review record.",
          });
        }
      }
    }
    const beforeStale = before.doc.findings.reduce(
      (acc, f) => acc + assessFinding(before.doc, f).stale_reviews,
      0,
    );
    const afterStale = after.doc.findings.reduce(
      (acc, f) => acc + assessFinding(after.doc, f).stale_reviews,
      0,
    );
    summary.reviews.newly_stale = Math.max(0, afterStale - beforeStale);
  } else {
    summary.findings.unchanged = after.doc.findings.length;
  }

  changes.sort((a, b) => {
    const dimCmp = compareStrings(a.dimension, b.dimension);
    if (dimCmp !== 0) return dimCmp;
    const typeCmp = compareStrings(a.change_type, b.change_type);
    return typeCmp !== 0 ? typeCmp : compareStrings(a.key, b.key);
  });

  const bindingHash = computeCursorBindingHash(
    "compare_report_versions",
    {
      privacy_mode: policy.mode,
      report_id: reportId,
      before_hash: before.hash,
      after_hash: after.hash,
      dimensions: [...dims].sort(compareStrings),
      include_values: input.include_values,
    },
    policy.cursorKey,
  );

  const paginated = paginateSlice(changes, {
    limit: input.limit,
    cursor: input.cursor,
    bindingHash,
  });

  return {
    privacy_mode: policy.mode,
    report_id: outReportId,
    before: {
      revision_hash: before.hash,
      is_historical_revision: before.isHistorical,
      updated_at: before.doc.updated_at,
      status: before.doc.status,
    },
    after: {
      revision_hash: after.hash,
      is_historical_revision: after.isHistorical,
      updated_at: after.doc.updated_at,
      status: after.doc.status,
    },
    summary,
    changes: [...paginated.items],
    pagination: paginated.pagination,
    redacted_count: redactedCount,
    epistemic_note:
      "Changes reflect differences between stored versions only; a newer or modified finding is not automatically more accurate.",
    untrusted_content_notice: UNTRUSTED_CONTENT_NOTICE,
  };
}
