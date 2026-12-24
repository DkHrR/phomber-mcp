import { createHmac } from "node:crypto";
import { z } from "zod/v4";
import { canonicalJSON, contentHash } from "../domain/integrity.js";
import { ToolApplicationError } from "../errors/mcp-error-mapper.js";

export const MAX_CURSOR_LENGTH = 256;
const CURSOR_VERSION = 1;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

export const PaginationMetaSchema = z
  .object({
    limit: z.number().int().min(1),
    returned: z.number().int().min(0),
    total: z.number().int().min(0),
    has_more: z.boolean(),
    next_cursor: z.string().min(1).max(MAX_CURSOR_LENGTH).nullable(),
  })
  .strict();

export type PaginationMeta = z.infer<typeof PaginationMetaSchema>;

const CursorPayloadSchema = z
  .object({
    v: z.literal(CURSOR_VERSION),
    o: z.number().int().safe().min(0),
    f: z.string().regex(/^[a-f0-9]{16}$/),
  })
  .strict();

/**
 * Computes a short, deterministic integrity-bound hash for pagination cursors.
 * When a session `hmacKey` is supplied, uses HMAC-SHA256 so cursors cannot be
 * forged or replayed across sessions or privacy modes. Never embeds filesystem
 * paths, personal report contents, or raw search query strings.
 */
export function computeCursorBindingHash(tool: string, binding: unknown, hmacKey?: Buffer): string {
  if (hmacKey !== undefined) {
    return createHmac("sha256", hmacKey)
      .update(canonicalJSON({ tool, binding }), "utf8")
      .digest("hex")
      .slice(0, 16);
  }
  return contentHash({ tool, binding }).slice(0, 16);
}

export function encodeCursor(offset: number, bindingHash: string): string {
  if (!Number.isSafeInteger(offset) || offset < 0 || !/^[a-f0-9]{16}$/.test(bindingHash)) {
    throw new ToolApplicationError("INVALID_CURSOR", "Unable to encode pagination cursor.");
  }
  const encoded = Buffer.from(
    JSON.stringify({ v: CURSOR_VERSION, o: offset, f: bindingHash }),
    "utf8",
  ).toString("base64url");
  if (encoded.length > MAX_CURSOR_LENGTH) {
    throw new ToolApplicationError("INVALID_CURSOR", "Pagination cursor exceeds maximum length.");
  }
  return encoded;
}

export function decodeCursor(cursor: string, expectedBindingHash: string): number {
  if (cursor.length === 0 || cursor.length > MAX_CURSOR_LENGTH || !BASE64URL_PATTERN.test(cursor)) {
    throw new ToolApplicationError("INVALID_CURSOR");
  }

  let parsedRaw: unknown;
  try {
    const decoded = Buffer.from(cursor, "base64url").toString("utf8");
    // Reject non-canonical base64url strings with trailing garbage bits.
    if (Buffer.from(decoded, "utf8").toString("base64url") !== cursor) {
      throw new ToolApplicationError("INVALID_CURSOR");
    }
    parsedRaw = JSON.parse(decoded) as unknown;
  } catch {
    throw new ToolApplicationError("INVALID_CURSOR");
  }

  const parsed = CursorPayloadSchema.safeParse(parsedRaw);
  if (!parsed.success || parsed.data.f !== expectedBindingHash) {
    throw new ToolApplicationError("INVALID_CURSOR");
  }

  return parsed.data.o;
}

export interface PaginateOptions {
  readonly limit: number;
  readonly cursor?: string | undefined;
  readonly bindingHash: string;
}

export interface PaginatedResult<T> {
  readonly items: readonly T[];
  readonly pagination: PaginationMeta;
}

/**
 * Deterministically slices an ordered array using a validated opaque cursor.
 */
export function paginateSlice<T>(
  allItems: readonly T[],
  options: PaginateOptions,
): PaginatedResult<T> {
  const total = allItems.length;
  const offset =
    options.cursor !== undefined ? decodeCursor(options.cursor, options.bindingHash) : 0;

  if (offset > 0 && offset >= total) {
    throw new ToolApplicationError("INVALID_CURSOR");
  }

  const items = allItems.slice(offset, offset + options.limit);
  const nextOffset = offset + items.length;
  const hasMore = nextOffset < total;

  return {
    items,
    pagination: {
      limit: options.limit,
      returned: items.length,
      total,
      has_more: hasMore,
      next_cursor: hasMore ? encodeCursor(nextOffset, options.bindingHash) : null,
    },
  };
}
