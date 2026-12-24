# Data Model & Validation Pipeline: `phomber-mcp`

> **Phase 3B Status:** Implemented and verified against synthetic fixtures and independent upstream reference vectors pinned to `s41r4j/phomber` commit `94ffbeb72d2efaefc476fe7f13d167f981d26a1b` (`phomber@0.0.2`). No additional MCP tools are registered in this phase; future tools in Phase 4 consume `PhomberDataAdapter`.

---

## 1. Supported Upstream Versions

| Attribute | Value |
| --- | --- |
| **Upstream repository** | `https://github.com/s41r4j/phomber` |
| **Verified commit hash** | `94ffbeb72d2efaefc476fe7f13d167f981d26a1b` |
| **Upstream package version** | `0.0.2` (Gen2) |
| **Supported `schema_version`** | `"1.0"` (both top-level `Investigation` and nested `input`) |
| **Unsupported versions** | Any value other than literal `"1.0"` fails closed with `UNSUPPORTED_SCHEMA_VERSION` |

---

## 2. Validation Pipeline

```mermaid
flowchart TD
    Caller["Caller / Future MCP Tool"] --> IdCheck["1. Validate reportId / hash format"]
    IdCheck --> Reader["2. PhomberWorkspaceReader (Phase 3A O_RDONLY + containment)"]
    Reader --> Complexity["3. Iterative JSON Complexity Guard (src/security/json-complexity.ts)"]
    Complexity --> Branch{"Document Kind"}
    Branch -->|"investigation.json"| InvHash["4a. Compute contentHash(raw) before schema parse"]
    Branch -->|"revisions/<sha256>.json"| RevVerify["4b. assertContentHash(raw, revisionHash)"]
    Branch -->|"snapshots/<sha256>.json"| SnapVerify["4c. assertContentHash(raw, snapshotHash)"]
    InvHash --> ValidateInv["5a. Version, ID match, Zod InvestigationSchema & referential integrity"]
    RevVerify --> ValidateInv
    SnapVerify --> ValidateSnap["5b. Zod JsonValueSchema (arbitrary sanitized JSON)"]
    ValidateInv --> Freeze["6. Iterative deepFreezeClone()"]
    ValidateSnap --> Freeze
    Freeze --> Out["Typed, Immutable Domain Result"]
```

Key ordering invariant: **complexity checks and SHA-256 integrity checks always run on the raw parsed JSON before schema stripping or transformation.**

---

## 3. Schema Relationships (`src/domain/schemas/`)

All schemas use **Zod v4** (`zod/v4`) with `z.infer`-derived TypeScript types and zero `any` or unchecked casts.

| Module | Exported Schemas | Upstream Source | Unknown-Field Policy |
| --- | --- | --- | --- |
| `src/domain/schemas/common.ts` | `JsonValueSchema`, `DepthSchema`, `StatusSchema`, `InvestigationStatusSchema`, `ReportIdSchema`, `ContentHashSchema`, `PartialDateSchema`, `DateValueSchema`, `BoundedStringSchema`, `BoundedStringArraySchema`, `EvidenceIdsSchema` | `src/core/schema.ts:13-22`, `schemas/investigation.schema.json` | Strict on `DateValueSchema`; arbitrary plain JSON keys on `JsonValueSchema` |
| `src/domain/schemas/subject.ts` | `RecordEntrySchema`, `SocialSchema`, `ProfessionalSchema`, `SubjectSchema`, `ResearchOptionsSchema`, `ImportedEvidenceSchema`, `SubjectInputSchema` | `schemas/subject.schema.json`, `src/core/schema.ts:25-54` | `.strict()` on `SubjectInput`, `Subject`, `ResearchOptions`, `Social`, `ImportedEvidence`; `.catchall(JsonValueSchema)` on explicitly extensible `RecordEntry` and `Professional`; `z.record(z.string(), JsonValueSchema)` on `custom` and `metadata` |
| `src/domain/schemas/article.ts` | `CitedTextSchema`, `ArticleParagraphBlockSchema`, `ArticleQuoteBlockSchema`, `ArticleSubheadingBlockSchema`, `ArticleListBlockSchema`, `ArticleTableRowSchema`, `ArticleTableBlockSchema`, `ArticleBlockSchema`, `ArticleSectionSchema`, `AIResearchSchema` | `schemas/article.schema.json`, `schemas/investigation.schema.json:327-604` | `.strict()` on every object; discriminated union on `block.type`; table row width equals `columns.length`; section requires `paragraphs` or `blocks` |
| `src/domain/schemas/investigation.ts` | `FindingSchema`, `SourceSchema`, `EvidenceSchema`, `ConnectionSchema`, `TimelineEntrySchema`, `ResearchTimingSchema`, `APICallSchema`, `ResearchUsageSchema`, `UsageFieldSchema`, `PortraitSchema`, `ReviewDecisionSchema`, `CollectionTaskSchema`, `InvestigationSchema`, `validateInvestigationDocument()` | `schemas/investigation.schema.json`, `src/core/types.ts`, `src/ai/usage.ts`, `src/core/schema.ts:91-124`, `src/core/article.ts:46-112` | `.strict()` on every object (including empty `{}` variant of `UsageFieldSchema`) |

### Verified Upstream Discrepancies

1. **Snapshot payloads have no envelope schema:** Upstream `preserveSource()` (`src/workspace/index.ts:158-160`) persists arbitrary sanitized `unknown` JSON with no `schema_version` or `id`. Actual payloads include raw API JSON (objects, arrays, or primitives), `{ pages: Json[] }` for multi-page responses (`src/core/engine.ts:372-373`), and `{ url, content }` for web-fetch and local PDF extraction (`src/ai/deepseek.ts:353`). Snapshots are therefore verified by complexity check, `assertContentHash()`, and `JsonValueSchema`.
2. **Loose `input` in `investigation.schema.json`:** `schemas/investigation.schema.json:43-45` types `input` only as `{ "type": "object" }`, whereas `src/core/schema.ts:96` validates it strictly against `schemas/subject.schema.json` plus semantic rules (`ai_only` conflicts, at least one identifier). `phomber-mcp` enforces full `SubjectInputSchema`.
3. **`ai` wrapper vs. `article.schema.json`:** `schemas/article.schema.json` covers only `{ sections }`; `schemas/investigation.schema.json:327-604` wraps it with `model`, `status`, `limitations`, and optional `provider`.
4. **`usage` object shapes:** `schemas/investigation.schema.json:624-626` types `usage` as `{ "type": "object" }`, `src/ai/usage.ts` defines `ResearchUsage`, and `src/reports/html.ts:131` writes `{}` when `inv.usage` is absent. `UsageFieldSchema` accepts either strict `ResearchUsageSchema` or strict empty `{}`.
5. **Extensible `subject.schema.json` sub-objects:** `RecordEntry`, `professional`, `custom`, and `metadata` allow arbitrary JSON properties upstream; all other objects reject unknown keys.
6. **Legacy vs. strict article attribution:** `validateInvestigationDocument()` mirrors upstream `src/core/schema.ts:122` (`strictAttribution: false`) so historical reports remain loadable while excluding evidence whose finding's **current evidence-bound review** has `decision === "rejected"` or `identity === "different"`. Stale reviews (mismatched `evidence_hash`) do not suppress historical citations.

### Referential Integrity Checks

`validateInvestigationDocument(raw, expectedReportId)` enforces:
- Plain JSON object root, literal `schema_version === "1.0"`, and `id === expectedReportId` (valid-format mismatches throw `REPORT_ID_MISMATCH`).
- Unique IDs across `sources`, `findings`, `evidence`, `reviews`, and `tasks`.
- Every `finding.source_ids[]`, `timeline[].source_ids[]`, `connections[].source_ids[]`, and `portrait.source_id` exists in `sources`.
- Every `evidence` record references an existing `source_id` and `finding_id`, and that `source_id` appears in the parent finding's `source_ids`.
- No review combines `decision: "accepted"` with `identity: "different"`.
- Article sections have unique case-insensitive titles, avoid reserved template titles (`references`, `external links`, `article metadata`), cite only eligible evidence IDs, keep table row widths aligned with columns, and match `quote` block text as an exact substring of at least one cited evidence excerpt.

---

## 4. Validated Data Adapter API (`src/adapters/phomber-adapter.ts`)

`PhomberDataAdapter` (constructed via `createPhomberAdapter(reader, options?)`) depends only on the narrow `WorkspaceReaderPort` interface — it performs zero direct filesystem calls, network requests, caching, or mutations.

| Method | Return Type | Pipeline Behavior |
| --- | --- | --- |
| `listReportIds()` | `Promise<readonly string[]>` | Re-validates each ID via `validateReportId()` and returns a frozen array. |
| `listRevisionHashes(reportId)` | `Promise<readonly string[]>` | Added in Phase 5 (`listRevisionHashes?` optional on `WorkspaceReaderPort`). Validates `reportId`, enumerates containment-safe, single-link, non-symlink `<sha256>.json` filenames under `revisions/` without reading contents (returns `[]` if `revisions/` is absent or reader omits the port method). SHA-256 integrity is verified when `getRevision()` loads a file. |
| `getInvestigation(reportId)` | `Promise<ValidatedInvestigation>` | Reads `investigation.json`, checks complexity, checks plain-object root, computes `contentHash(raw)` on raw JSON, runs `validateInvestigationDocument()`, returns frozen `{ reportId, contentHash, document }` (deep-frozen clone). |
| `getRevision(reportId, revisionHash)` | `Promise<ValidatedRevision>` | Reads `revisions/<hash>.json`, checks complexity, verifies `assertContentHash(raw, revisionHash)` **before** schema parsing, runs `validateInvestigationDocument(raw, reportId)`, returns frozen `{ reportId, revisionHash, document }` (deep-frozen clone). |
| `getSnapshot(reportId, snapshotHash)` | `Promise<ValidatedSnapshot>` | Reads `snapshots/<hash>.json`, checks complexity, verifies `assertContentHash(raw, snapshotHash)` **before** Zod parsing, validates `JsonValueSchema`, returns frozen `{ reportId, snapshotHash, payload }` (deep-frozen clone). |

`deepFreezeClone()` traverses iteratively (no recursion) and uses `Object.defineProperty()` so keys such as `"__proto__"` remain own data properties without mutating `Object.prototype`.

---

## 5. Integrity Verification Rules (`src/domain/integrity.ts`)

Verified against upstream `src/core/trust.ts:5-17, 36-44` at commit `94ffbeb72d2efaefc476fe7f13d167f981d26a1b`:

- **`canonicalJSON(value, limits?)`:** Iterative serializer sorting object keys by **UTF-16 code unit order** (`a < b ? -1 : a > b ? 1 : 0`, not `localeCompare`), omitting object properties whose value is `undefined`, preserving array order (serializing `undefined` array elements as `null`), emitting compact JSON, and safely handling `"__proto__"` via `Object.entries()`. Enables `allowUndefined: true` only for programmatic objects matching upstream `canonicalJSON`.
- **`contentHash(value, limits?)`:** Lowercase 64-character hex SHA-256 digest of `canonicalJSON(value, limits)` encoded as UTF-8.
- **`findingFingerprint(inv, finding, limits?)`:** `contentHash()` over `{ subject: inv.input.subject, finding: { id, category, field, value, identity, status }, evidence: inv.evidence.filter(e => e.finding_id === finding.id), sources: inv.sources.filter(s => finding.source_ids.includes(s.id)) }`.
- **`assertContentHash(rawValue, expectedHash, limits?)`:** Validates `expectedHash`, runs `assertJsonComplexity(rawValue, limits)` (disallowing `undefined`), computes `contentHash()`, and throws `INTEGRITY_MISMATCH` on mismatch.

> **Epistemic boundary:** Matching SHA-256 digests establish **local retention consistency** after preservation only. They do **not** establish external timestamps, source authenticity, identity ownership, or factual accuracy of an investigation's claims.

---

## 6. JSON Complexity Limits (`src/security/json-complexity.ts`)

All traversal is iterative with ancestor tracking to prevent call-stack exhaustion and circular references before recursive Zod validation or canonicalization.

| Limit | Default | Hard Configurable Max | Justification |
| --- | --- | --- | --- |
| `maxDepth` | `32` | `64` | Deepest upstream `investigation.schema.json` path is ~7 levels (`ai.sections[].blocks[].rows[].cells[]`); `32` accommodates `subject.custom`/`metadata` and API snapshot payloads. |
| `maxNodes` | `50,000` | `200,000` | Bounds total CPU/memory work for validation and cloning. |
| `maxArrayLength` | `5,000` | `50,000` | Upstream section/block/row/subject caps are 12–200; `5,000` accommodates large findings/sources/evidence/usage logs and paginated API snapshots. |
| `maxObjectKeys` | `500` | `5,000` | Covers large API objects in snapshots while preventing wide-object DoS. |
| `maxStringLength` | `1,600,000` | `4,194,304` (4 MiB chars) | Accommodates upstream `portrait.data_url` max length of `1,500,000` base64 chars; applies to both string values and object keys. |

Invalid overrides (non-integer, `< 1`, or above hard max) throw `INVALID_CONFIGURATION`. Non-finite numbers (`NaN`, `Infinity`), functions, `Date`, symbols, circular references, and unexpected `undefined` values throw `INVALID_DOCUMENT_STRUCTURE`.

---

## 7. Known Compatibility Limitations

1. **Future upstream schema versions:** Reports with `schema_version !== "1.0"` are rejected (`UNSUPPORTED_SCHEMA_VERSION`) rather than partially parsed.
2. **Legacy unknown fields:** Strict objects reject unrecognized properties even if an older or forked PH0MBER build added extra metadata keys.
3. **Heterogeneous snapshots:** Because upstream stores raw sanitized adapter payloads without a wrapper schema, `getSnapshot()` guarantees hash integrity and valid JSON structure, not adapter-specific inner field types.
4. **Optional workspace indexes omitted:** `profiles.json`, `collections.json`, `library.json`, and `search.sqlite` are not read in Phase 3B.
5. **Double complexity pass in `PhomberDataAdapter`:** For clarity and standalone safety of exported functions, `getRevision()`/`getSnapshot()` call `assertJsonComplexity()` directly before `assertContentHash()`, which validates complexity again. This adds linear CPU overhead bounded by `maxNodes`.
6. **Runtime parity scope:** Conformance is tested against pinned commit `94ffbeb72d2efaefc476fe7f13d167f981d26a1b` synthetic fixtures and reference vectors; real-world historical workspaces produced by older PH0MBER builds have not been tested.

---

## 8. Error Code Reference (`src/errors/workspace-error.ts`)

All errors are `WorkspaceError` instances with static, sanitized messages (zero raw Zod issues, host paths, OS errors, credentials, or document contents).

| Code | Phase | Retryable | Meaning |
| --- | --- | --- | --- |
| `INVALID_CONFIGURATION` | 3A / 3B | No | Invalid workspace config or complexity limit override |
| `WORKSPACE_NOT_FOUND` | 3A | No | Configured workspace root or `reports/` missing |
| `INVALID_REPORT_ID` | 3A | No | Report identifier fails upstream regex |
| `INVALID_CONTENT_HASH` | 3A / 3B | No | Hash is not 64 lowercase hex chars |
| `PATH_NOT_ALLOWED` | 3A | No | Traversal, separator, drive/UNC/ADS, or non-allowlisted target |
| `UNSAFE_FILE_TYPE` | 3A | No | Symlink, junction, non-regular file, or hard-link count `!== 1n` |
| `REPORT_NOT_FOUND` | 3A | No | Report, revision, snapshot missing or marked deleted |
| `FILE_TOO_LARGE` | 3A | No | Input exceeds configured byte cap before or during read |
| `INVALID_ENCODING` | 3A | No | Invalid UTF-8 byte sequence |
| `INVALID_JSON` | 3A | No | Empty or syntactically malformed JSON |
| `PERMISSION_DENIED` | 3A | No | OS denied read access |
| `FILE_CHANGED` | 3A | Yes | File identity, size, `mtimeNs`, or `nlink` changed during read |
| `READ_FAILED` | 3A | Yes | Sanitized read or handle-close failure |
| `UNSUPPORTED_SCHEMA_VERSION` | 3B | No | `schema_version` is missing or not `"1.0"` |
| `SCHEMA_VALIDATION_FAILED` | 3B | No | Zod schema, semantic rule, or referential integrity failure |
| `INTEGRITY_MISMATCH` | 3B | No | Computed SHA-256 digest differs from expected revision/snapshot hash |
| `REPORT_ID_MISMATCH` | 3B | No | Document `id` is valid-format but differs from requested `reportId` |
| `DOCUMENT_TOO_COMPLEX` | 3B | No | Depth, node count, array length, key count, or string length exceeded |
| `INVALID_DOCUMENT_STRUCTURE` | 3B | No | Non-object investigation root, non-plain object, non-finite number, circular ref, or non-JSON value |
