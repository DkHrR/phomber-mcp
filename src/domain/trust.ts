import { z } from "zod/v4";
import { findingFingerprint } from "./integrity.js";
import type { Evidence, Finding, Investigation } from "./schemas/index.js";

/**
 * Derived finding trust assessment mirroring upstream `assessFinding()` in
 * `src/core/trust.ts:45-58` (commit 94ffbeb72d2efaefc476fe7f13d167f981d26a1b).
 *
 * NOTE: Full Crossref ORCID / supplied-DOI cross-linking from upstream
 * `src/core/publications.ts` is not yet mirrored. Therefore, Crossref
 * publication records are conservatively quarantined (`unverified-publication-attribution`)
 * unless explicitly accepted with `identity === "matched"` by an evidence-bound review.
 */
export const TrustAssessmentSchema = z
  .object({
    extraction: z.enum(["source-backed", "supplied"]),
    identity: z.enum(["unresolved", "supplied-resource", "matched", "different"]),
    claim: z.enum(["unassessed", "conflicting", "accepted", "rejected"]),
    review: z.enum(["pending", "accepted", "rejected", "needs-review"]),
    stale_reviews: z.number().int().min(0),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

export type TrustAssessment = z.infer<typeof TrustAssessmentSchema>;

export function assessFinding(inv: Investigation, finding: Finding): TrustAssessment {
  const hash = findingFingerprint(inv, finding);
  const reviews = (inv.reviews ?? []).filter((review) => review.finding_id === finding.id);
  const current = reviews.filter((review) => review.evidence_hash === hash).at(-1);

  return {
    extraction: finding.source_ids.length > 0 ? "source-backed" : "supplied",
    identity:
      current?.identity === "matched" || current?.identity === "different"
        ? current.identity
        : finding.identity === "anchored"
          ? "supplied-resource"
          : "unresolved",
    claim:
      current?.decision === "accepted"
        ? "accepted"
        : current?.decision === "rejected"
          ? "rejected"
          : finding.status === "conflicting"
            ? "conflicting"
            : "unassessed",
    review: current?.decision ?? "pending",
    stale_reviews: reviews.filter((review) => review.evidence_hash !== hash).length,
    fingerprint: hash,
  };
}

export interface ArticleEligibilityResult {
  readonly eligible: boolean;
  readonly reason:
    | "missing-finding"
    | "review-rejected"
    | "identity-different"
    | "unverified-publication-attribution"
    | null;
}

export function evaluateEvidenceArticleEligibility(
  inv: Investigation,
  evidence: Evidence,
  findingsById?: ReadonlyMap<string, Finding>,
  assessmentCache?: Map<string, TrustAssessment>,
): ArticleEligibilityResult {
  const finding =
    findingsById?.get(evidence.finding_id) ??
    inv.findings.find((entry) => entry.id === evidence.finding_id);
  return evaluateFindingArticleEligibility(inv, finding, assessmentCache);
}

export function evaluateFindingArticleEligibility(
  inv: Investigation,
  finding: Finding | undefined,
  assessmentCache?: Map<string, TrustAssessment>,
): ArticleEligibilityResult {
  if (finding === undefined) {
    return { eligible: false, reason: "missing-finding" };
  }

  let assessment = assessmentCache?.get(finding.id);
  if (assessment === undefined) {
    assessment = assessFinding(inv, finding);
    assessmentCache?.set(finding.id, assessment);
  }

  if (assessment.claim === "rejected") {
    return { eligible: false, reason: "review-rejected" };
  }
  if (assessment.identity === "different") {
    return { eligible: false, reason: "identity-different" };
  }
  // Conservative fail-closed guard matching upstream `src/core/publications.ts`:
  // do not mark Crossref publication findings article-eligible without full
  // publication attribution verification or an accepted matched analyst review.
  if (finding.category === "publications") {
    const hasCrossrefSource = inv.sources.some(
      (source) => source.adapter === "crossref" && finding.source_ids.includes(source.id),
    );
    if (
      hasCrossrefSource &&
      !(assessment.identity === "matched" && assessment.review === "accepted")
    ) {
      return { eligible: false, reason: "unverified-publication-attribution" };
    }
  }
  return { eligible: true, reason: null };
}

export function deriveSubjectDisplayLabel(inv: Investigation): string {
  const subject = inv.input.subject;
  const candidates: readonly (string | undefined)[] = [
    subject.name,
    subject.preferred_name,
    subject.usernames?.[0],
    subject.socials?.[0]?.username,
    subject.socials?.[0]?.url,
    subject.domains?.[0],
    subject.websites?.[0],
    subject.professional?.company,
    subject.professional?.companies?.[0],
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  return inv.id;
}
