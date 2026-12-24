import { z } from "zod/v4";
import { WorkspaceError } from "../../errors/workspace-error.js";
import { isPlainJsonObject } from "../../security/json-complexity.js";
import { REPORT_ID_PATTERN } from "../../workspace/path-containment.js";
import { findingFingerprint } from "../integrity.js";
import { AIResearchSchema, type ArticleSection } from "./article.js";
import {
  ContentHashSchema,
  DateValueSchema,
  DepthSchema,
  InvestigationStatusSchema,
  ReportIdSchema,
  SUPPORTED_SCHEMA_VERSION,
  StatusSchema,
  isFiniteTimestamp,
} from "./common.js";
import { SubjectInputSchema } from "./subject.js";

/**
 * Mirrors upstream `schemas/investigation.schema.json`, `src/core/types.ts`,
 * `src/ai/usage.ts`, and `src/core/schema.ts:91-124`.
 */
export const FindingSchema = z
  .object({
    id: z.string(),
    category: z.string(),
    field: z.string(),
    value: z.string(),
    status: StatusSchema,
    source_ids: z.array(z.string()),
    confidence: z
      .object({
        score: z.number().min(0).max(1).nullable(),
        explanation: z.string(),
      })
      .strict(),
    identity: z.enum(["provided", "candidate", "anchored"]),
  })
  .strict();
export type Finding = z.infer<typeof FindingSchema>;

export const SourceSchema = z
  .object({
    id: z.string(),
    adapter: z.string(),
    url: z.string(),
    retrieved_at: z.string(),
    status: z.enum(["ok", "unavailable", "unsupported"]),
    detail: z.string().optional(),
    cached: z.boolean().optional(),
    adapter_version: z.string().optional(),
    error_code: z.string().optional(),
    final_url: z.string().optional(),
    snapshot_hash: ContentHashSchema.optional(),
    pages: z.number().int().min(1).max(5).optional(),
  })
  .strict();
export type Source = z.infer<typeof SourceSchema>;

export const EvidenceSchema = z
  .object({
    id: z.string(),
    finding_id: z.string(),
    source_id: z.string(),
    excerpt: z.string(),
    retrieved_at: z.string(),
  })
  .strict();
export type Evidence = z.infer<typeof EvidenceSchema>;

export const ConnectionSchema = z
  .object({
    name: z.string(),
    relationship: z.string(),
    source_ids: z.array(z.string()),
    status: StatusSchema,
  })
  .strict();
export type Connection = z.infer<typeof ConnectionSchema>;

export const TimelineEntrySchema = z
  .object({
    title: z.string(),
    date: DateValueSchema,
    source_ids: z.array(z.string()),
    status: StatusSchema,
  })
  .strict();
export type TimelineEntry = z.infer<typeof TimelineEntrySchema>;

export const ResearchTimingSchema = z
  .object({
    started_at: z.string(),
    finished_at: z.string().optional(),
    duration_ms: z.number().min(0).optional(),
  })
  .strict();
export type ResearchTiming = z.infer<typeof ResearchTimingSchema>;

export const APICallSchema = z
  .object({
    endpoint: z.string(),
    started_at: z.string(),
    finished_at: z.string(),
    status: z.number().int(),
    prompt_tokens: z.number().finite().min(0),
    completion_tokens: z.number().finite().min(0),
    cache_hit_tokens: z.number().finite().min(0),
    cache_miss_tokens: z.number().finite().min(0),
    billable_tool: z.boolean(),
    model: z.string().optional(),
    usage_observed: z.boolean().optional(),
  })
  .strict();
export type APICall = z.infer<typeof APICallSchema>;

export const ResearchUsageSchema = z
  .object({
    calls: z.array(APICallSchema),
    totals: z
      .object({
        model_calls: z.number().int().min(0),
        search_calls: z.number().int().min(0),
        fetch_calls: z.number().int().min(0),
        prompt_tokens: z.number().finite().min(0),
        completion_tokens: z.number().finite().min(0),
      })
      .strict(),
    estimated_usd_min: z.number().finite().min(0).nullable(),
    estimated_usd_max: z.number().finite().min(0).nullable(),
    pricing_source: z.string(),
    pricing_note: z.string(),
    balance_change: z
      .array(
        z
          .object({
            currency: z.string(),
            amount: z.number().finite(),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();
export type ResearchUsage = z.infer<typeof ResearchUsageSchema>;

// Upstream `investigation.schema.json` types `usage` as `{ type: "object" }` and `html.ts:131`
// writes `{}` when absent. Accept either an empty object or the strict `ResearchUsage` contract.
export const UsageFieldSchema = z.union([ResearchUsageSchema, z.object({}).strict()]);
export type UsageField = z.infer<typeof UsageFieldSchema>;

export const PortraitSchema = z
  .object({
    data_url: z
      .string()
      .max(1_500_000)
      .regex(/^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/),
    source_id: z.string().max(4096),
    original_url: z.string().max(4096),
    retrieved_at: z.string().max(4096),
    caption: z.string().max(4096),
  })
  .strict();
export type Portrait = z.infer<typeof PortraitSchema>;

export const ReviewDecisionSchema = z
  .object({
    id: z.string().min(1),
    finding_id: z.string().min(1),
    evidence_hash: ContentHashSchema,
    decision: z.enum(["accepted", "rejected", "needs-review"]),
    identity: z.enum(["unresolved", "matched", "different"]),
    reason: z
      .string()
      .min(1)
      .max(2000)
      .refine((value) => value.trim().length > 0),
    analyst: z
      .string()
      .min(1)
      .max(120)
      .refine((value) => value.trim().length > 0),
    created_at: z.string().refine(isFiniteTimestamp),
  })
  .strict()
  .refine((review) => !(review.decision === "accepted" && review.identity === "different"));
export type ReviewDecision = z.infer<typeof ReviewDecisionSchema>;

export const CollectionTaskSchema = z
  .object({
    id: z.string(),
    adapter: z.string(),
    url: z.string(),
    status: z.enum(["queued", "running", "succeeded", "failed", "skipped", "cancelled", "partial"]),
    started_at: z.string().optional(),
    finished_at: z.string().optional(),
    detail: z.string().optional(),
  })
  .strict();
export type CollectionTask = z.infer<typeof CollectionTaskSchema>;

export const InvestigationSchema = z
  .object({
    schema_version: z.literal(SUPPORTED_SCHEMA_VERSION),
    id: ReportIdSchema,
    created_at: z.string(),
    updated_at: z.string(),
    status: InvestigationStatusSchema,
    input: SubjectInputSchema,
    findings: z.array(FindingSchema),
    sources: z.array(SourceSchema),
    evidence: z.array(EvidenceSchema),
    connections: z.array(ConnectionSchema),
    timeline: z.array(TimelineEntrySchema),
    plan: z.array(z.string()),
    warnings: z.array(z.string()),
    summary: z.string(),
    depth: DepthSchema,
    ai: AIResearchSchema.optional(),
    research_timing: ResearchTimingSchema.optional(),
    usage: UsageFieldSchema.optional(),
    portrait: PortraitSchema.optional(),
    reviews: z.array(ReviewDecisionSchema).optional(),
    tasks: z.array(CollectionTaskSchema).optional(),
  })
  .strict();
export type Investigation = z.infer<typeof InvestigationSchema>;

function hasUniqueIds(records: readonly { readonly id: string }[]): boolean {
  return new Set(records.map((record) => record.id)).size === records.length;
}

function computeEligibleArticleEvidenceIds(inv: Investigation): Set<string> {
  const findingsById = new Map<string, Finding>(
    inv.findings.map((finding) => [finding.id, finding]),
  );
  const eligible = new Set<string>();

  for (const item of inv.evidence) {
    const finding = findingsById.get(item.finding_id);
    if (!finding) {
      continue;
    }
    const fingerprint = findingFingerprint(inv, finding);
    const currentReview = (inv.reviews ?? [])
      .filter((review) => review.finding_id === finding.id && review.evidence_hash === fingerprint)
      .at(-1);

    const isRejected = currentReview?.decision === "rejected";
    const isDifferentIdentity = currentReview?.identity === "different";
    if (!isRejected && !isDifferentIdentity) {
      eligible.add(item.id);
    }
  }

  return eligible;
}

function validateArticleReferences(inv: Investigation, sections: readonly ArticleSection[]): void {
  const allowedEvidenceIds = computeEligibleArticleEvidenceIds(inv);
  const evidenceById = new Map(inv.evidence.map((entry) => [entry.id, entry]));
  const seenTitles = new Set<string>();

  const assertEvidenceIds = (ids: readonly string[]): void => {
    for (const id of ids) {
      if (!allowedEvidenceIds.has(id)) {
        throw new WorkspaceError(
          "SCHEMA_VALIDATION_FAILED",
          "Article section references missing or ineligible evidence.",
        );
      }
    }
  };

  for (const section of sections) {
    const normalizedTitle = section.title.trim().toLowerCase();
    if (seenTitles.has(normalizedTitle)) {
      throw new WorkspaceError(
        "SCHEMA_VALIDATION_FAILED",
        "Article contains duplicate section titles.",
      );
    }
    seenTitles.add(normalizedTitle);

    if (/^(references|external links|article metadata)$/.test(normalizedTitle)) {
      throw new WorkspaceError(
        "SCHEMA_VALIDATION_FAILED",
        "Article contains a reserved section title.",
      );
    }

    if (section.blocks !== undefined) {
      for (const block of section.blocks) {
        if (block.type === "paragraph") {
          assertEvidenceIds(block.evidence_ids);
        } else if (block.type === "quote") {
          assertEvidenceIds(block.evidence_ids);
          const matchesExcerpt = block.evidence_ids.some((id) =>
            evidenceById.get(id)?.excerpt.includes(block.text),
          );
          if (!matchesExcerpt) {
            throw new WorkspaceError(
              "SCHEMA_VALIDATION_FAILED",
              "Article quotation does not match cited evidence.",
            );
          }
        } else if (block.type === "list") {
          for (const item of block.items) {
            assertEvidenceIds(item.evidence_ids);
          }
        } else if (block.type === "table") {
          for (const row of block.rows) {
            assertEvidenceIds(row.evidence_ids);
          }
        }
      }
    }

    if (section.paragraphs !== undefined) {
      for (const paragraph of section.paragraphs) {
        assertEvidenceIds(paragraph.evidence_ids);
      }
    }
  }
}

function assertReferentialIntegrity(inv: Investigation): void {
  if (!hasUniqueIds(inv.sources) || !hasUniqueIds(inv.findings) || !hasUniqueIds(inv.evidence)) {
    throw new WorkspaceError(
      "SCHEMA_VALIDATION_FAILED",
      "Investigation contains duplicate record identifiers.",
    );
  }
  if (!hasUniqueIds(inv.reviews ?? []) || !hasUniqueIds(inv.tasks ?? [])) {
    throw new WorkspaceError(
      "SCHEMA_VALIDATION_FAILED",
      "Investigation contains duplicate audit record identifiers.",
    );
  }

  const sourceIds = new Set(inv.sources.map((source) => source.id));
  const findingsById = new Map(inv.findings.map((finding) => [finding.id, finding]));

  for (const finding of inv.findings) {
    if (finding.source_ids.some((id) => !sourceIds.has(id))) {
      throw new WorkspaceError(
        "SCHEMA_VALIDATION_FAILED",
        "Finding references a missing source identifier.",
      );
    }
  }

  for (const item of inv.evidence) {
    const parentFinding = findingsById.get(item.finding_id);
    if (!sourceIds.has(item.source_id) || !parentFinding?.source_ids.includes(item.source_id)) {
      throw new WorkspaceError(
        "SCHEMA_VALIDATION_FAILED",
        "Evidence references a broken finding or source relationship.",
      );
    }
  }

  for (const entry of [...inv.timeline, ...inv.connections]) {
    if (entry.source_ids.some((id) => !sourceIds.has(id))) {
      throw new WorkspaceError(
        "SCHEMA_VALIDATION_FAILED",
        "Timeline or connection references a missing source identifier.",
      );
    }
  }

  if (inv.portrait !== undefined && !sourceIds.has(inv.portrait.source_id)) {
    throw new WorkspaceError(
      "SCHEMA_VALIDATION_FAILED",
      "Portrait references a missing source identifier.",
    );
  }

  if (inv.ai !== undefined) {
    validateArticleReferences(inv, inv.ai.sections);
  }
}

/**
 * Validates an untrusted parsed object as a PH0MBER Gen2 Investigation v1.0
 * matching the requested `expectedReportId`. Never leaks raw Zod issues,
 * host paths, or document contents in thrown errors.
 */
export function validateInvestigationDocument(
  raw: unknown,
  expectedReportId: string,
): Investigation {
  if (!isPlainJsonObject(raw)) {
    throw new WorkspaceError(
      "INVALID_DOCUMENT_STRUCTURE",
      "Investigation document must be a JSON object.",
    );
  }

  if (raw["schema_version"] !== SUPPORTED_SCHEMA_VERSION) {
    throw new WorkspaceError(
      "UNSUPPORTED_SCHEMA_VERSION",
      "Investigation document schema version is unsupported.",
    );
  }

  const rawId = raw["id"];
  if (typeof rawId === "string" && REPORT_ID_PATTERN.test(rawId) && rawId !== expectedReportId) {
    throw new WorkspaceError(
      "REPORT_ID_MISMATCH",
      "Investigation document identifier does not match the requested report.",
    );
  }

  const parsed = InvestigationSchema.safeParse(raw);
  if (!parsed.success) {
    throw new WorkspaceError(
      "SCHEMA_VALIDATION_FAILED",
      "Investigation document failed schema validation.",
    );
  }

  if (parsed.data.id !== expectedReportId) {
    throw new WorkspaceError(
      "REPORT_ID_MISMATCH",
      "Investigation document identifier does not match the requested report.",
    );
  }

  assertReferentialIntegrity(parsed.data);
  return parsed.data;
}
