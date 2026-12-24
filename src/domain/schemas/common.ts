import { z } from "zod/v4";
import { CONTENT_HASH_PATTERN, REPORT_ID_PATTERN } from "../../workspace/path-containment.js";

/**
 * Shared upstream PH0MBER Gen2 schema primitives verified at commit
 * 94ffbeb72d2efaefc476fe7f13d167f981d26a1b.
 */
export const SUPPORTED_SCHEMA_VERSION = "1.0" as const;

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue =
  JsonPrimitive | readonly JsonValue[] | { readonly [key: string]: JsonValue };

export const JsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number().finite(),
    z.boolean(),
    z.null(),
    z.array(JsonValueSchema),
    z.record(z.string(), JsonValueSchema),
  ]),
);

export const DepthSchema = z.enum(["quick", "standard", "deep"]);
export type Depth = z.infer<typeof DepthSchema>;

export const StatusSchema = z.enum([
  "user-provided",
  "verified",
  "corroborated",
  "lead",
  "conflicting",
  "unavailable",
]);
export type FindingStatus = z.infer<typeof StatusSchema>;

export const InvestigationStatusSchema = z.enum(["running", "complete", "partial", "interrupted"]);
export type InvestigationStatus = z.infer<typeof InvestigationStatusSchema>;

export const ReportIdSchema = z.string().regex(REPORT_ID_PATTERN);
export const ContentHashSchema = z.string().regex(CONTENT_HASH_PATTERN);

/**
 * Mirrors upstream `validPartialDate()` in `src/core/schema.ts:13-22`.
 */
export function isValidPartialDate(value: string): boolean {
  const match = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(value);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const monthToken = match[2];
  const dayToken = match[3];
  if (monthToken === undefined) {
    return true;
  }
  const month = Number(monthToken);
  if (month < 1 || month > 12) {
    return false;
  }
  if (dayToken === undefined) {
    return true;
  }
  const day = Number(dayToken);
  const isLeap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const maxDay = daysInMonth[month - 1];
  return maxDay !== undefined && day >= 1 && day <= maxDay;
}

export const PartialDateSchema = z
  .string()
  .regex(/^\d{4}(-\d{2}(-\d{2})?)?$/)
  .refine(isValidPartialDate);

export const DateValueSchema = z
  .object({
    start: PartialDateSchema.optional(),
    end: PartialDateSchema.optional(),
    precision: z.enum(["day", "month", "year", "unknown"]).optional(),
    uncertain: z.boolean().optional(),
  })
  .strict();
export type DateValue = z.infer<typeof DateValueSchema>;

export const BoundedStringSchema = z.string().min(1).max(4096);
export const BoundedStringArraySchema = z.array(BoundedStringSchema).max(100);

export function isFiniteTimestamp(value: string): boolean {
  return Number.isFinite(Date.parse(value));
}

export const EvidenceIdsSchema = z
  .array(z.string())
  .min(1)
  .max(200)
  .refine((ids) => new Set(ids).size === ids.length);
