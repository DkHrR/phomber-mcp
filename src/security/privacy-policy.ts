import { createHmac, randomBytes } from "node:crypto";
import { z } from "zod/v4";
import { ToolApplicationError } from "../errors/mcp-error-mapper.js";
import type { ResponsePolicy } from "../server/response.js";
import { REPORT_ID_PATTERN } from "../workspace/path-containment.js";
import { isPlainJsonObject } from "./json-complexity.js";
import { sanitizeText } from "./output-privacy.js";

/**
 * Trusted server-side privacy modes. There is intentionally NO `off` or
 * unredacted mode; tool arguments can never weaken the configured policy.
 */
export const PRIVACY_MODES = ["standard", "strict"] as const;
export type PrivacyMode = (typeof PRIVACY_MODES)[number];

export const OPAQUE_REPORT_REF_PATTERN = /^rpt_[a-f0-9]{16}$/;
export const ToolReportIdSchema = z
  .string()
  .refine(
    (value) => REPORT_ID_PATTERN.test(value) || OPAQUE_REPORT_REF_PATTERN.test(value),
    "Invalid report identifier format.",
  );
const MAX_OPAQUE_REFS = 10_000;

/**
 * Session-scoped bidirectional mapping between real report IDs and opaque
 * `rpt_<hmac16>` tokens used in `strict` mode so identifying report IDs never
 * leave the server while remaining usable across tool calls in the same session.
 */
export class SessionReportRefCodec {
  private readonly key: Buffer;
  private readonly tokenToReal = new Map<string, string>();
  private readonly realToToken = new Map<string, string>();

  constructor(sessionKey: Buffer = randomBytes(32)) {
    this.key = Buffer.from(sessionKey);
  }

  toOpaque(realReportId: string): string {
    const existing = this.realToToken.get(realReportId);
    if (existing !== undefined) {
      return existing;
    }
    const digest = createHmac("sha256", this.key).update(realReportId, "utf8").digest("hex");
    const token = `rpt_${digest.slice(0, 16)}`;
    if (this.tokenToReal.size >= MAX_OPAQUE_REFS) {
      const oldestToken = this.tokenToReal.keys().next().value;
      if (oldestToken !== undefined) {
        const oldestReal = this.tokenToReal.get(oldestToken);
        this.tokenToReal.delete(oldestToken);
        if (oldestReal !== undefined) {
          this.realToToken.delete(oldestReal);
        }
      }
    }
    this.tokenToReal.set(token, realReportId);
    this.realToToken.set(realReportId, token);
    return token;
  }

  resolveInput(suppliedId: string): string {
    if (!OPAQUE_REPORT_REF_PATTERN.test(suppliedId)) {
      return suppliedId;
    }
    const resolved = this.tokenToReal.get(suppliedId);
    if (resolved === undefined) {
      throw new ToolApplicationError("REPORT_NOT_FOUND");
    }
    return resolved;
  }
}

export interface PrivacyPolicy {
  readonly mode: PrivacyMode;
  readonly cursorKey: Buffer;
  readonly reportRefs: SessionReportRefCodec;
  readonly maxSummaryChars: number;
  readonly maxFindingValueChars: number;
  readonly maxExcerptChars: number;
  readonly maxSnippetChars: number;
  readonly maxClaimPreviewChars: number;
  readonly omitReportNames: boolean;
  readonly omitFindingValues: boolean;
  readonly omitExcerpts: boolean;
  readonly omitFreeTextSections: boolean;
  readonly omitClaimPreviews: boolean;
  readonly omitSnippets: boolean;
  readonly suppressQueryTermsEcho: boolean;
  readonly originOnlyUrls: boolean;
  readonly opaqueReportIds: boolean;
}

export function createPrivacyPolicy(
  mode: PrivacyMode = "standard",
  sessionKey: Buffer = randomBytes(32),
): PrivacyPolicy {
  const keyCopy = Buffer.from(sessionKey);
  const reportRefs = new SessionReportRefCodec(
    createHmac("sha256", keyCopy).update("report-refs", "utf8").digest(),
  );
  const cursorKey = createHmac("sha256", keyCopy).update("cursor-binding", "utf8").digest();

  if (mode === "strict") {
    return Object.freeze({
      mode: "strict",
      cursorKey,
      reportRefs,
      maxSummaryChars: 0,
      maxFindingValueChars: 0,
      maxExcerptChars: 0,
      maxSnippetChars: 0,
      maxClaimPreviewChars: 0,
      omitReportNames: true,
      omitFindingValues: true,
      omitExcerpts: true,
      omitFreeTextSections: true,
      omitClaimPreviews: true,
      omitSnippets: true,
      suppressQueryTermsEcho: true,
      originOnlyUrls: true,
      opaqueReportIds: true,
    });
  }

  return Object.freeze({
    mode: "standard",
    cursorKey,
    reportRefs,
    maxSummaryChars: 1000,
    maxFindingValueChars: 300,
    maxExcerptChars: 800,
    maxSnippetChars: 200,
    maxClaimPreviewChars: 300,
    omitReportNames: false,
    omitFindingValues: false,
    omitExcerpts: false,
    omitFreeTextSections: false,
    omitClaimPreviews: false,
    omitSnippets: false,
    suppressQueryTermsEcho: false,
    originOnlyUrls: false,
    opaqueReportIds: false,
  });
}

export function formatReportIdForOutput(policy: PrivacyPolicy, realReportId: string): string {
  return policy.opaqueReportIds ? policy.reportRefs.toOpaque(realReportId) : realReportId;
}

export function resolveReportIdInput(policy: PrivacyPolicy, suppliedId: string): string {
  if (OPAQUE_REPORT_REF_PATTERN.test(suppliedId)) {
    if (!policy.opaqueReportIds) {
      throw new ToolApplicationError("INVALID_REPORT_ID");
    }
    return policy.reportRefs.resolveInput(suppliedId);
  }
  return suppliedId;
}

// Identifier/enum keys that must remain exact tokens (never mutated by free-text regexes).
const PRESERVED_STRING_KEYS: ReadonlySet<string> = new Set([
  "report_id",
  "content_hash",
  "revision_hash",
  "snapshot_hash",
  "fingerprint",
  "citation_id",
  "evidence_id",
  "finding_id",
  "source_id",
  "id",
  "next_cursor",
  "trust_boundary",
  "algorithm",
  "status",
  "depth",
  "mode",
  "engine",
  "origin",
  "support_kind",
  "change_type",
  "dimension",
  "extraction",
  "identity",
  "claim",
  "review",
  "created_at",
  "updated_at",
  "retrieved_at",
  "code",
  "category",
  "privacy_mode",
]);

/**
 * Iterative non-mutating defense-in-depth `ResponsePolicy` that re-scans every
 * non-identifier string field inside tool output before output-schema validation
 * and UTF-8 byte-size budgeting. Never mutates original domain objects.
 */
export function createDefenseInDepthResponsePolicy(policy: PrivacyPolicy): ResponsePolicy {
  return Object.freeze({
    transform: (input: unknown): unknown => {
      const cloneNode = (value: unknown, key: string | undefined): unknown => {
        if (typeof value === "string") {
          if (key !== undefined && PRESERVED_STRING_KEYS.has(key)) {
            return value;
          }
          if (key === "url" || key === "final_url") {
            return value; // Already sanitized via `sanitizeUrl` in domain services.
          }
          return sanitizeText(value).text;
        }
        if (value === null || typeof value !== "object") {
          return value;
        }
        if (Array.isArray(value)) {
          return value.map((item) => cloneNode(item, undefined));
        }
        if (!isPlainJsonObject(value)) {
          return value;
        }
        const out: Record<string, unknown> = {};
        for (const [entryKey, entryVal] of Object.entries(value)) {
          if (entryVal === undefined) {
            continue;
          }
          Object.defineProperty(out, entryKey, {
            value: cloneNode(entryVal, entryKey),
            writable: true,
            enumerable: true,
            configurable: true,
          });
        }
        // Attach active mode only if the schema didn't already declare it? Keep schemas clean!
        void policy;
        return out;
      };
      return cloneNode(input, undefined);
    },
  });
}
