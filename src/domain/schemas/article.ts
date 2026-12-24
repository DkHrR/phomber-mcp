import { z } from "zod/v4";
import { EvidenceIdsSchema } from "./common.js";

/**
 * Mirrors upstream `schemas/article.schema.json` and the `ai` block of
 * `schemas/investigation.schema.json:327-604`.
 */
export const NonEmptyTextSchema = z
  .string()
  .min(1)
  .max(6000)
  .refine((value) => value.trim().length > 0);

export const ShortTitleSchema = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value.trim().length > 0);

export const CitedTextSchema = z
  .object({
    text: NonEmptyTextSchema,
    evidence_ids: EvidenceIdsSchema,
  })
  .strict();
export type CitedText = z.infer<typeof CitedTextSchema>;

export const ArticleParagraphBlockSchema = z
  .object({
    type: z.literal("paragraph"),
    text: NonEmptyTextSchema,
    evidence_ids: EvidenceIdsSchema,
  })
  .strict();

export const ArticleQuoteBlockSchema = z
  .object({
    type: z.literal("quote"),
    text: NonEmptyTextSchema,
    evidence_ids: EvidenceIdsSchema,
  })
  .strict();

export const ArticleSubheadingBlockSchema = z
  .object({
    type: z.literal("subheading"),
    title: ShortTitleSchema,
  })
  .strict();

export const ArticleListBlockSchema = z
  .object({
    type: z.literal("list"),
    ordered: z.boolean().optional(),
    items: z.array(CitedTextSchema).min(1).max(100),
  })
  .strict();

export const ArticleTableRowSchema = z
  .object({
    cells: z
      .array(
        z
          .string()
          .min(1)
          .max(4000)
          .refine((value) => value.trim().length > 0),
      )
      .min(1)
      .max(12),
    evidence_ids: EvidenceIdsSchema,
  })
  .strict();

export const ArticleTableBlockSchema = z
  .object({
    type: z.literal("table"),
    caption: z.string().max(500).optional(),
    columns: z.array(ShortTitleSchema).min(1).max(12),
    rows: z.array(ArticleTableRowSchema).min(1).max(100),
  })
  .strict()
  .refine((table) => table.rows.every((row) => row.cells.length === table.columns.length));

export const ArticleBlockSchema = z.discriminatedUnion("type", [
  ArticleParagraphBlockSchema,
  ArticleQuoteBlockSchema,
  ArticleSubheadingBlockSchema,
  ArticleListBlockSchema,
  ArticleTableBlockSchema,
]);
export type ArticleBlock = z.infer<typeof ArticleBlockSchema>;

export const ArticleSectionSchema = z
  .object({
    title: ShortTitleSchema,
    paragraphs: z.array(CitedTextSchema).max(100).optional(),
    blocks: z.array(ArticleBlockSchema).min(1).max(100).optional(),
  })
  .strict()
  .refine((section) => section.paragraphs !== undefined || section.blocks !== undefined);
export type ArticleSection = z.infer<typeof ArticleSectionSchema>;

export const AIResearchSchema = z
  .object({
    provider: z.string().optional(),
    model: z.string(),
    status: z.enum(["complete", "partial"]),
    sections: z.array(ArticleSectionSchema).max(30),
    limitations: z.array(z.string()),
  })
  .strict();
export type AIResearch = z.infer<typeof AIResearchSchema>;
