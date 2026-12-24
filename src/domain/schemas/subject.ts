import { z } from "zod/v4";
import {
  BoundedStringArraySchema,
  BoundedStringSchema,
  DateValueSchema,
  DepthSchema,
  JsonValueSchema,
  SUPPORTED_SCHEMA_VERSION,
  isFiniteTimestamp,
} from "./common.js";

/**
 * Mirrors upstream `schemas/subject.schema.json` and `validateInput()` in
 * `src/core/schema.ts:25-54`.
 *
 * Unknown-field policy:
 * - Strict objects (Input, Subject, Research, Social, ImportedEvidence) reject unknown keys.
 * - Explicitly extensible upstream objects (RecordEntry, professional, custom, metadata)
 *   validate additional properties as strict `JsonValue` via `.catchall(JsonValueSchema)`.
 */
export const RecordEntrySchema = z
  .object({
    date: DateValueSchema.optional(),
    sources: BoundedStringArraySchema.optional(),
  })
  .catchall(JsonValueSchema);
export type RecordEntry = z.infer<typeof RecordEntrySchema>;

export const SocialSchema = z
  .object({
    platform: BoundedStringSchema,
    username: BoundedStringSchema.optional(),
    url: BoundedStringSchema.optional(),
  })
  .strict()
  .refine((social) => social.username !== undefined || social.url !== undefined);
export type Social = z.infer<typeof SocialSchema>;

export const ProfessionalSchema = z
  .object({
    company: BoundedStringSchema.optional(),
    companies: BoundedStringArraySchema.optional(),
    history: z.array(RecordEntrySchema).max(100).optional(),
  })
  .catchall(JsonValueSchema);
export type Professional = z.infer<typeof ProfessionalSchema>;

export const SubjectSchema = z
  .object({
    type: BoundedStringSchema.optional(),
    name: BoundedStringSchema.optional(),
    first_name: BoundedStringSchema.optional(),
    middle_name: BoundedStringSchema.optional(),
    surname: BoundedStringSchema.optional(),
    preferred_name: BoundedStringSchema.optional(),
    biography: BoundedStringSchema.optional(),
    nationality: BoundedStringSchema.optional(),
    location: BoundedStringSchema.optional(),
    aliases: BoundedStringArraySchema.optional(),
    usernames: BoundedStringArraySchema.optional(),
    languages: BoundedStringArraySchema.optional(),
    websites: BoundedStringArraySchema.optional(),
    domains: BoundedStringArraySchema.optional(),
    education: z.array(RecordEntrySchema).max(100).optional(),
    projects: z.array(RecordEntrySchema).max(100).optional(),
    connections: z.array(RecordEntrySchema).max(100).optional(),
    achievements: z.array(RecordEntrySchema).max(100).optional(),
    publications: z.array(RecordEntrySchema).max(100).optional(),
    organizations: z.array(RecordEntrySchema).max(100).optional(),
    community: z.array(RecordEntrySchema).max(100).optional(),
    timeline: z.array(RecordEntrySchema).max(100).optional(),
    digital_footprint: z.array(RecordEntrySchema).max(100).optional(),
    professional: ProfessionalSchema.optional(),
    socials: z.array(SocialSchema).max(100).optional(),
    custom: z.record(z.string(), JsonValueSchema).optional(),
    metadata: z.record(z.string(), JsonValueSchema).optional(),
  })
  .strict();
export type Subject = z.infer<typeof SubjectSchema>;

export const ResearchOptionsSchema = z
  .object({
    depth: DepthSchema.optional(),
    offline: z.boolean().optional(),
    ai: z.boolean().optional(),
    ai_only: z.boolean().optional(),
    omit: BoundedStringArraySchema.optional(),
    max_ai_calls: z.number().int().min(1).max(1000).optional(),
    max_output_tokens: z.number().int().min(1).max(32000).optional(),
  })
  .strict();
export type ResearchOptions = z.infer<typeof ResearchOptionsSchema>;

export const ImportedEvidenceSchema = z
  .object({
    category: BoundedStringSchema,
    field: BoundedStringSchema,
    value: BoundedStringSchema,
    url: BoundedStringSchema,
    excerpt: BoundedStringSchema,
    retrieved_at: BoundedStringSchema.refine(isFiniteTimestamp),
  })
  .strict();
export type ImportedEvidence = z.infer<typeof ImportedEvidenceSchema>;

const OutputFormatSchema = z.enum(["html", "json"]);

export const SubjectInputSchema = z
  .object({
    schema_version: z.literal(SUPPORTED_SCHEMA_VERSION),
    subject: SubjectSchema,
    research: ResearchOptionsSchema.optional(),
    output: z
      .array(OutputFormatSchema)
      .min(1)
      .refine((items) => new Set(items).size === items.length)
      .optional(),
    evidence: z.array(ImportedEvidenceSchema).max(100).optional(),
  })
  .strict()
  .refine(
    (value) =>
      !(value.research?.ai_only && (value.research.offline || value.research.ai === false)),
  )
  .refine((value) => {
    const s = value.subject;
    const candidates: (string | undefined)[] = [
      s.name,
      ...(s.usernames ?? []),
      ...(s.socials ?? []).map((entry) => entry.username ?? entry.url),
      ...(s.websites ?? []),
      ...(s.domains ?? []),
      s.professional?.company,
      ...(s.professional?.companies ?? []),
    ];
    return candidates.some((candidate) => typeof candidate === "string" && candidate.trim() !== "");
  });
export type SubjectInput = z.infer<typeof SubjectInputSchema>;
