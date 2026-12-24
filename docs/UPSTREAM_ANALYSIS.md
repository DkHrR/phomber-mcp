# Upstream Analysis: PH0MBER (`s41r4j/phomber`)

> **Phase 1 & Phase 3B Verification Note:** Initial upstream findings were verified directly against `s41r4j/phomber` commit `94ffbeb72d2efaefc476fe7f13d167f981d26a1b` on **2026-12-22**. Phase 3B additionally audited schema-vs-persistence discrepancies and executed upstream `src/core/trust.ts` directly to generate independent reference vectors (see [DATA_MODEL.md](DATA_MODEL.md)). No upstream code was modified.

## 1. Inspection Baseline

| Attribute | Verified Value |
| --- | --- |
| **Upstream repository** | `https://github.com/s41r4j/phomber` |
| **Inspected commit hash** | `94ffbeb72d2efaefc476fe7f13d167f981d26a1b` |
| **Commit date** | `2026-11-20 16:10:32 +0530` |
| **Commit summary** | `Merge pull request #34 from s41r4j/codex/release-0.0.2` |
| **Git tags** | None present in shallow clone (`git tag --list` returned empty) |
| **Package name / version** | `phomber` `0.0.2` (also confirmed on npm registry: `0.0.2`, license `MIT`) |
| **Product generation** | `Gen2` (TypeScript/Node.js rewrite; legacy Python versions archived separately) |
| **License (Gen2)** | MIT (`LICENSE`, Copyright (c) 2026 s41r4j) |
| **License (Legacy Python)** | Original terms including GPLv3 (`legacy/LICENSE`, `legacy/README.md`) |
| **Existing MCP integration** | **None.** Repository-wide search confirmed zero MCP server/client code. |

> **Windows checkout note:** Cloning upstream on a case-insensitive filesystem emits a collision warning between `.archive/v2.0/README.md` and `.archive/v2.0/readme.md`. Neither file is part of the active Gen2 runtime.

### Single `mcp` String Match in Upstream

A full-text search across tracked non-binary files for `\bmcp\b|model context protocol` returned a single hit in `docs/CODE_AUDIT.md:75`:

> "Details OAuth authentication and its MCP tool catalog were verified through Codex. Direct reference-search tools remained unavailable in this running chat..."

This refers to an external design-reference MCP used while building the project's website, **not** an MCP integration for PH0MBER.

---

## 2. Current Version and Technology Stack

Verified from `package.json`, `tsconfig.json`, `.github/workflows/ci.yml`, and `src/core/project.ts`:

- **Runtime:** Node.js `>=22.0.0` (CI matrix in `.github/workflows/ci.yml` tests Node `22` and `24` on `ubuntu-latest`, `macos-latest`, and `windows-latest`).
- **Module system:** ESM (`"type": "module"`).
- **Language / compiler:** TypeScript `5.9.3` (`strict: true`, `noUncheckedIndexedAccess: true`, `target: "ES2022"`, `module: "NodeNext"`, `moduleResolution: "NodeNext"`).
- **Production dependencies (`package.json:74-79`):**
  - `ajv` `8.20.0` (JSON Schema draft-07 validation for input and investigation records)
  - `libphonenumber-js` `1.12.31` (offline phone metadata parsing)
  - `tldts` `7.5.4` (domain/TLD parsing)
  - `unpdf` `1.6.0` (local text-based PDF extraction in an isolated worker)
- **Dev dependencies (`package.json:80-83`):**
  - `@types/node` `22.19.1`
  - `typescript` `5.9.3`
- **Test runner:** Built-in `node --test tests/*.test.mjs` (`package.json:62`).
- **Optional built-in module:** `node:sqlite` (`DatabaseSync`) used for rebuildable FTS5 search in `src/workspace/search.ts:15-20`, with automatic fallback to `portable-scan` if `ERR_UNKNOWN_BUILTIN_MODULE`.
- **Legacy Python / Docker:** Gen2 does **not** run Python or Docker (`legacy/README.md:19`, `docs/USAGE.md:210`). Root `phomber.py`, `pyproject.toml`, `Dockerfile`, `.archive/`, and `legacy/phomber-python-legacy.zip` are historical artifacts.

---

## 3. Repository Structure and Architecture

Active Gen2 directories verified via `git ls-files`:

```text
phomber/
├── schemas/
│   ├── article.schema.json         # Draft-07 schema for AI article template 1.0
│   ├── investigation.schema.json   # Draft-07 schema for investigation output v1
│   └── subject.schema.json         # Draft-07 schema for investigation input v1
├── src/
│   ├── adapters/                   # documents.ts, http.ts, index.ts, pdf-worker.ts
│   ├── admin/                      # collections.ts
│   ├── ai/                         # credentials.ts, deepseek.ts, index.ts, usage.ts
│   ├── catalog/                    # grouping.ts, index.ts (profile version grouping v2)
│   ├── cli/                        # help.ts, index.ts, input.ts, interactive.ts, output.ts
│   ├── core/                       # article.ts, concurrency.ts, contacts.ts, engine.ts,
│   │                               # identity.ts, project.ts, publications.ts, research.ts,
│   │                               # schema.ts, search.ts, trust.ts, types.ts
│   ├── legacy-commands/            # email.ts, index.ts (6+ standalone scanners)
│   ├── reports/                    # admin.ts, article.ts, branding.ts, catalog-pages.ts,
│   │                               # html.ts, library.ts, manage.ts, portrait.ts, shell.ts,
│   │                               # workbench.ts
│   ├── server/                     # index.ts (loopback wiki HTTP server, port 4317)
│   └── workspace/                  # index.ts (storage/locks/revisions), search.ts (FTS5)
├── scripts/                        # build/clean/prepare/check-package/check-site/local helpers
├── examples/                       # subject.json, extended-subject.json
├── tests/                          # 17 *.test.mjs suites
├── docs/                           # 13 guides (AI, USAGE, SOURCES, ANALYST_WORKFLOW, etc.)
├── website/                        # Standalone GitHub Pages guide (index.html, CNAME, .nojekyll)
├── legacy/                         # Preserved Python archive guide, SHA256SUMS, GPLv3 LICENSE, ZIP
└── .archive/                       # Archived v1.0, v2.0, unreleasedv3 Python files
```

### Upstream Architectural Characteristics

1. **Local-first file store:** All investigations are stored as validated JSON files under a per-user workspace directory with content-addressed revisions and source snapshots.
2. **Bounded public-source adapters:** `src/adapters/index.ts` supports automated adapters for GitHub, GitLab, DEV Community, Hugging Face, Wikidata, Crossref, Google Public DNS, RDAP, Internet Archive CDX, MACLookup, and offline `libphonenumber-js`, plus `local-pdf` (`docs/SOURCES.md:7-19,56`).
3. **Optional billed AI synthesis:** DeepSeek (`src/ai/deepseek.ts`) handles web search/fetch and article generation. `--no-ai` and `--offline` disable it.
4. **Trust & attribution separation:** `src/core/trust.ts` explicitly separates **extraction**, **identity**, **claim**, and **review** assessments and binds analyst reviews to a SHA-256 `findingFingerprint`.
5. **Publication attribution guardrails:** `src/core/publications.ts` prevents cross-co-author name assembly and separates `author-name-only` leads from `linked-publication` works.
6. **Handle-led identity separation:** `src/core/identity.ts` separates investigator-supplied handle seeds from discovered full names.

---

## 4. Available Programmatic Interfaces

### Verified Absence of Public Library API

| Interface | Status in `phomber@0.0.2` | Evidence |
| --- | --- | --- |
| **npm `exports` map** | **Not present** | Verified in `package.json` and `npm view phomber version exports license --json` |
| **npm `main` / `module` / `types`** | **Not present** | Only `"bin": { "phomber": "dist/cli/index.js" }` is declared (`package.json:31-33`) |
| **CLI executable** | **Present** | `phomber` with `--format json` on commands (`src/cli/index.ts:35-38,104`) |
| **Loopback HTTP server** | **Present (HTML-first, no REST JSON API)** | `src/server/index.ts`, binds `127.0.0.1:4317` |
| **MCP server / client** | **Not present** | Repo-wide search confirmed none |

> **Important:** Although `package.json:34-58` includes `dist` and `src` in `"files"`, deep-importing internal modules from `phomber/dist/...` is **not** a supported contract and must be avoided.

### CLI Commands Producing JSON (`--format json`)

Verified in `src/cli/index.ts`:

- `phomber reports --format json` → `IndexEntry[]` (`workspace.list()`)
- `phomber search <query> --format json` → `{ engine, results: IndexEntry[] }` (capped at 100 results)
- `phomber review <REPORT_ID> --format json` → finding assessment summaries
- `phomber history <REPORT_ID> --format json` → `{ hash, updated_at, status, findings }[]`
- `phomber diff <REPORT_ID> <REVISION_HASH> --format json` → `compareReports(revision, current)` (findings only)
- `phomber verify <REPORT_ID> --format json` → revision/snapshot integrity summary
- `phomber library --format json` → archived wiki article metadata
- `phomber config --format json` → resolved config + workspace path
- `phomber find ... --format json` → full `Investigation` JSON (triggers research — **out of scope** for read-only MCP)

### Loopback HTTP Server Endpoints (`src/server/index.ts`)

Read-only (`GET`/`HEAD`) routes that return JSON:

- `/reports/<id>/profile.json` (full `Investigation` JSON)
- `/reports/<id>/sources.json`
- `/reports/<id>/evidence.json`
- `/reports/<id>/connections.json`
- `/reports/<id>/timeline.json`
- `/reports/<id>/usage.json`
- `/reports/<id>/export.json` (`Content-Disposition: attachment`)
- `/reports/<id>/graph.json` (`provenanceGraph(inv)`)
- `/reports/<id>/revisions/<sha256>.json`
- `/reports/<id>/snapshots/<sha256>.json`

There are **no** JSON endpoints for listing reports, searching reports, listing profiles, or reading collections/library; those routes return rendered HTML only (`src/server/index.ts:140-179`). The server also enforces `Host: 127.0.0.1:<port>` (`src/server/index.ts:54-58`) and requires `Origin` + CSRF tokens for `POST /manage/*`.

---

## 5. Local Report Storage and Data Formats

### Workspace Resolution (`src/workspace/index.ts:39-41`, `docs/USAGE.md:140-161`)

- Override: `process.env.PHOMBER_HOME` (resolved with `path.resolve()`)
- Default POSIX: `~/.phomber`
- Default Windows: `%USERPROFILE%\.phomber`
- Shared across global npm, `npx`, direct Node, and checkout invocations on the same OS user account.
- Permissions: directories created with `0o700`, files with `0o600` on POSIX; Windows uses inherited user ACLs (`docs/RESPONSIBLE_USE.md:9`). **Data is not encrypted at rest.**

### Workspace Directory Layout

```text
.phomber/
├── config.json                        # { schema_version: "1.0", port: 4317, ai: { provider, model } }
├── credentials.json                   # SENSITIVE: { deepseek: "<plaintext API key>" } - NEVER READ
├── profiles.json                      # Profile grouping registry (version: 1, grouping_version: 2)
├── profiles-v1-<hash12>.backup.json   # Automatic migration backup from grouping v1
├── collections.json                   # Array of Collection objects (max 1000)
├── history.json                       # Interactive CLI command names only (max 100)
├── index.json                         # Derived IndexEntry[] cache
├── search.sqlite                      # Rebuildable SQLite FTS5 index (user_version = 1)
├── library.json                       # Optional imported WikiLibrary (max 10 MB, 500 articles)
├── profiles.lock/                     # Transient cross-process directory lock
├── cache/                             # 1-hour HTTP cache (<sha256>.json)
├── exports/                           # User-triggered report exports
├── logs/                              # Created on workspace init
├── deleted/
│   └── <report-id>.json               # { id, deleted_at } - blocks stale collector reuse
└── reports/
    └── <report-id>/                   # Pattern: ^[a-z0-9][a-z0-9-]{5,100}$
        ├── investigation.json         # Authoritative validated Investigation v1.0
        ├── profile.json               # Full Investigation copy (written by writeReport)
        ├── sources.json               # inv.sources array
        ├── evidence.json              # inv.evidence array
        ├── connections.json           # inv.connections array
        ├── timeline.json              # inv.timeline array
        ├── usage.json                 # inv.usage || {}
        ├── index.html                 # Rendered wiki HTML report
        ├── .write-lock/               # Transient per-report writer lock directory
        ├── revisions/
        │   └── <sha256>.json          # Content-addressed canonical JSON of prior & current states
        └── snapshots/
            └── <sha256>.json          # Content-addressed canonical JSON of sanitized source payloads
```

### Critical Side-Effect Discovery for Read-Only MCP

Direct inspection of upstream code revealed that **all three high-level workspace helpers mutate disk**:

1. `Workspace.init()` (`src/workspace/index.ts:42-68`) creates directories and writes `config.json`.
2. `Catalog.read()` (`src/catalog/index.ts:209-211,367-368`) acquires `profiles.lock`, migrates v1 catalogs to v2 (writing backup files), and writes `profiles.json`.
3. `searchWorkspace()` (`src/workspace/search.ts:21-46`) creates/opens `search.sqlite` read-write and runs `BEGIN IMMEDIATE` + `INSERT`/`DELETE`.

**Implication:** `phomber-mcp` **must** implement its own pure read-only filesystem reader and must never invoke those upstream write paths.

### Report ID & Hash Formats

- **Report ID:** `<slug>-<uuid>` generated in `src/core/engine.ts:255-268`, validated by `/^[a-z0-9][a-z0-9-]{5,100}$/` (`src/workspace/index.ts:23`, `schemas/investigation.schema.json:27`).
- **Finding / Source / Evidence IDs:** First 16 hex chars of SHA-256 (`src/core/engine.ts:17-18,24-67`).
- **Revision / Snapshot hashes:** Full 64-char lowercase hex SHA-256 of `canonicalJSON(data)` (`src/core/trust.ts:5-17`).
- **Profile IDs:** `^profile-[a-f0-9-]{36}$` (`src/catalog/index.ts:224`).
- **Collection IDs:** `^collection-[a-f0-9-]{36}$` (`src/admin/collections.ts:24`).

### `profiles.json` Registry Schema (`src/catalog/index.ts:48-61,219-245`)

- `version: 1`
- `grouping_version: 2` (absent in legacy v1 catalogs)
- `assignments`: `Record<"report:<id>" | "archive:<id>", "profile-<uuid>">`
- `profiles`: `Record<"profile-<uuid>", { title, keys, first_seen_at, custom_title? }>`
- `manual`: `Record<articleKey, boolean>`
- `separations`: `[articleKey, articleKey][]`
- `redirects`: `Record<oldProfileId, targetProfileId>` (aliases after automatic grouping)

### `search.sqlite` Schema (`src/workspace/search.ts:30-32`)

- `PRAGMA user_version = 1`
- `documents(id TEXT PRIMARY KEY, hash TEXT NOT NULL, metadata TEXT NOT NULL)`
- `documents_fts` virtual table using `fts5(id UNINDEXED, name, content)`
- Indexed text (`src/workspace/index.ts:248-252`): `id + subjectSearchText(input.subject) + research-eligible findings (field + value) + articleText(safeArticleSections(inv))`.

---

## 6. Evidence, Trust, and Citation Schemas

### Top-Level `Investigation` (`schemas/investigation.schema.json`, `src/core/types.ts:128-160`)

Required fields (`additionalProperties: false`):

- `schema_version`: `"1.0"`
- `id`, `created_at`, `updated_at`
- `status`: `"running" | "complete" | "partial" | "interrupted"`
- `input`: validated against `schemas/subject.schema.json`
- `findings`: `Finding[]`
- `sources`: `Source[]`
- `evidence`: `Evidence[]`
- `connections`: `Connection[]`
- `timeline`: `TimelineEntry[]`
- `plan`: `string[]`
- `warnings`: `string[]`
- `summary`: `string`
- `depth`: `"quick" | "standard" | "deep"`

Optional fields:

- `ai`: `{ provider?, model, status: "complete" | "partial", limitations: string[], sections: ArticleSection[] }` (max 30 sections)
- `research_timing`: `{ started_at, finished_at?, duration_ms? }`
- `usage`: `{ calls, totals, estimated_usd_min, estimated_usd_max, pricing_source, pricing_note, balance_change? }` (`src/ai/usage.ts:16-30`)
- `portrait`: `{ data_url (max 1,500,000 chars base64!), source_id, original_url, retrieved_at, caption }`
- `reviews`: `ReviewDecision[]` (append-only analyst audit trail)
- `tasks`: `CollectionTask[]` (adapter execution history)

### Referential Integrity Rules (`src/core/schema.ts:91-124`)

Upstream `validateInvestigation()` enforces:

1. Duplicate IDs rejected across `sources`, `findings`, `evidence`, `reviews`, and `tasks`.
2. Every `finding.source_ids[]` entry must exist in `sources`.
3. Every `evidence` record must reference an existing `source_id` **and** `finding_id`, **and** that `source_id` must appear in that finding's `source_ids`.
4. Every `timeline[].source_ids[]`, `connections[].source_ids[]`, and `portrait.source_id` must exist in `sources`.
5. Timeline dates (`start`, `end`) must satisfy `validPartialDate` (`YYYY`, `YYYY-MM`, or `YYYY-MM-DD`).
6. No review may have `decision === "accepted"` with `identity === "different"`.
7. If `ai` is present, `ai.sections` is validated with `strictAttribution: false` so historical reports stay loadable while quarantined prose is filtered on display.

### Core Record Types

- **`Source`** (`src/core/types.ts:95-108`): `{ id, adapter, url, retrieved_at, status: "ok" | "unavailable" | "unsupported", detail?, cached?, snapshot_hash?, adapter_version?, error_code?, final_url?, pages? (1-5) }`
- **`Finding`** (`src/core/types.ts:76-85`): `{ id, category, field, value, status: "user-provided" | "verified" | "corroborated" | "lead" | "conflicting" | "unavailable", source_ids, confidence: { score: number | null, explanation }, identity: "provided" | "candidate" | "anchored" }`
  - Note: new findings always leave `confidence.score = null`; legacy reports may contain `1` (`docs/SOURCES.md:42`).
- **`Evidence`** (`src/core/types.ts:109-115`): `{ id, finding_id, source_id, excerpt, retrieved_at }` (excerpt capped at 2,000 chars on capture in `src/core/engine.ts:58`).
- **`ReviewDecision`** (`src/core/trust.ts:19-28`): `{ id, finding_id, evidence_hash, decision: "accepted" | "rejected" | "needs-review", identity: "unresolved" | "matched" | "different", reason, analyst, created_at }`
- **`TrustAssessment`** (`src/core/trust.ts:29-35`): derived by `assessFinding(inv, finding)` via `findingFingerprint()`:
  - `extraction`: `"source-backed" | "supplied"`
  - `identity`: `"unresolved" | "supplied-resource" | "matched" | "different"`
  - `claim`: `"unassessed" | "conflicting" | "accepted" | "rejected"`
  - `review`: `"pending" | "accepted" | "rejected" | "needs-review"`
  - `stale_reviews`: count of prior reviews whose `evidence_hash !== findingFingerprint(...)`

### How Citations Work (Implicit Graph)

Upstream has **no standalone `citations.json` file or `Citation` type**. Instead, citations are distributed across:

1. **AI Article blocks** (`schemas/article.schema.json`, `src/core/article.ts:4-32`):
   - Legacy `paragraphs[]`: `{ text, evidence_ids[] }`
   - Structured `blocks[]`: `paragraph`, `quote` (exact substring match enforced on cited excerpt), `subheading`, `list.items[]`, `table.rows[]` — each citing `evidence_ids[]` (1–200 unique IDs).
   - `safeArticleSections(inv)` (`src/core/article.ts:115-132`) strips blocks citing rejected, different-identity, or unattributed publication evidence.
2. **HTML footnotes** (`src/reports/article.ts:80-93`): dynamically numbers unique `source_id`s as `[1]`, `[2]`, … at render time (not persisted as stable numbers).
3. **Structured provenance links:** `findings[].source_ids`, `evidence[].{finding_id, source_id}`, `timeline[].source_ids`, `connections[].source_ids`, `portrait.source_id`.
4. **Provenance graph export** (`src/reports/workbench.ts:36-49`): `/reports/<id>/graph.json` builds nodes (`source:*`, `finding:*`) and edges (`reports` with `evidence_id`, `retrieved_at`).

---

## 7. Existing Export Capabilities

| Mechanism | Location | Contents |
| --- | --- | --- |
| `phomber reports export <ID> [--output DIR]` | `src/workspace/index.ts:285-316` | Copies root `*.json` / `*.html` files plus hash-verified `revisions/` and `snapshots/` into a `0o700` directory |
| `GET /reports/<ID>/export.json` | `src/server/index.ts:251-263` | Downloads full `Investigation` JSON |
| Per-report JSON slices | `src/reports/html.ts:125-133` | `profile.json`, `sources.json`, `evidence.json`, `connections.json`, `timeline.json`, `usage.json` |
| Provenance graph | `src/server/index.ts:132-136` | `graph.json` (generated on request) |
| Static HTML report | `src/reports/html.ts:134` | `index.html` (self-contained wiki view) |
| Object downloads | `src/server/index.ts:126-131` | `revisions/<sha256>.json`, `snapshots/<sha256>.json` |

**Not supported by upstream:** CSV, Markdown, PDF, SARIF, STIX/MISP, ZIP bundling, redacted exports, or paginated export endpoints.

---

## 8. Dependency Requirements and Licensing

### Upstream Runtime Dependencies

`phomber-mcp` does **not** need to depend on `phomber`, `libphonenumber-js`, `tldts`, or `unpdf` because it performs zero collection, zero phone parsing, and zero PDF extraction.

| Component | Upstream Requirement | `phomber-mcp` Requirement |
| --- | --- | --- |
| Node.js | `>=22.0.0` | `>=22.12.0` (aligned with Vitest 5.1.2 & Node 22/24 LTS) |
| `ajv` | `8.20.0` | Optional (can validate with Zod or mirror upstream draft-07 schema) |
| `libphonenumber-js`, `tldts`, `unpdf` | Required by upstream | **Not needed** |
| Python / Docker | Legacy only | **Not needed** |
| Paid AI API (DeepSeek) | Optional in upstream `find` | **Not needed** |

### Licensing and Redistribution Considerations

- **Gen2 (`phomber@0.0.2`):** MIT License (`LICENSE`). Permits derivative works, commercial use, modification, and redistribution with copyright notice retention.
- **Historical Python archive (`legacy/phomber-python-legacy.zip`, `.archive/`):** Retains original licenses including **GPLv3** (`legacy/LICENSE`, `legacy/README.md:3`).
- **Implication for `phomber-mcp`:** By building `phomber-mcp` as an independent **MIT-licensed** standalone TypeScript package that reads the local workspace format (and **never** copies or bundles upstream legacy Python code), there is zero GPLv3 copyleft contamination. If `phomber-mcp` later copies JSON schemas from `schemas/*.schema.json` for validation fixtures or conformance tests, upstream MIT attribution and copyright notice must be preserved in a `NOTICE` / `THIRD_PARTY_NOTICES.md` file.
- **Redistribution note:** Transitive dependency licenses of upstream `phomber` were **not** inspected in Phase 1 because upstream dependencies were not installed.

---

### Verified Schema, Type, and Persistence Discrepancies (Phase 3B Audit)

Direct inspection of `schemas/*.schema.json`, `src/core/schema.ts`, `src/core/engine.ts`, `src/ai/deepseek.ts`, `src/reports/html.ts`, and `src/workspace/index.ts` at commit `94ffbeb72d2efaefc476fe7f13d167f981d26a1b` confirmed six subtleties:

1. **Snapshots (`snapshots/<sha256>.json`):** `preserveSource()` (`src/workspace/index.ts:158-160`) stores arbitrary sanitized `unknown` JSON with no `schema_version` or `id` — including raw API JSON (objects, arrays, primitives), `{ pages: Json[] }` (`src/core/engine.ts:372-373`), or `{ url, content }` (`src/ai/deepseek.ts:353`).
2. **`input` field:** `schemas/investigation.schema.json:43-45` specifies `{ "type": "object" }`, whereas `src/core/schema.ts:96` strictly enforces `schemas/subject.schema.json` plus semantic rules (`ai_only` conflicts, at least one identifier).
3. **`ai` field:** `schemas/article.schema.json` defines `{ sections }` only; `schemas/investigation.schema.json:327-604` wraps it with `model`, `status`, `limitations`, and optional `provider`.
4. **`usage` field:** `schemas/investigation.schema.json:624-626` specifies `{ "type": "object" }`, `src/ai/usage.ts` defines `ResearchUsage`, and `src/reports/html.ts:131` writes `{}` when absent.
5. **Extensible subject objects:** `RecordEntry`, `professional`, `custom`, and `metadata` accept arbitrary JSON properties upstream; other schema objects set `additionalProperties: false`.
6. **Canonical key ordering:** `canonicalJSON()` (`src/core/trust.ts:10`) sorts keys via UTF-16 code-unit comparison (`a < b ? -1 : a > b ? 1 : 0`), not `localeCompare`, omits `undefined` object properties, and serializes `undefined` array items as `null`.

---

## 9. Verified Facts vs. Assumptions

### Verified Facts

- Upstream commit `94ffbeb72d2efaefc476fe7f13d167f981d26a1b` (`phomber` `0.0.2`) is a Node.js `>=22` / TypeScript ESM project under the MIT license.
- No MCP integration exists anywhere in the upstream repository.
- `phomber` declares no npm `exports` map; only the CLI binary is public.
- Upstream has no HTTP REST API for listing or searching reports.
- `Workspace.init()`, `Catalog.read()`, and `searchWorkspace()` write to disk and cannot be used in a strictly read-only server.
- Investigation JSON follows draft-07 `schemas/investigation.schema.json` (`schema_version: "1.0"`).
- `portrait.data_url` can be up to 1.5 MB of base64 image data inside `investigation.json`.
- `credentials.json` stores the DeepSeek API key in plaintext in the workspace root (`src/ai/credentials.ts:51-73`).
- `compareReports()` (`src/core/trust.ts:74-83`) compares **findings only** using `findingFingerprint()`, ignoring changes to narrative sections, sources, timeline, connections, or reviews that do not alter a finding's fingerprint.
- `redactResearchEmails()` (`src/core/contacts.ts:13-15`) runs only during capture/AI prompting; stored reports and historical revisions/snapshots are not automatically redacted on read.

### Assumptions / Open Unknowns

- **Real-world workspace scale:** Assumed personal workspaces contain tens to hundreds of reports (tens of MB total). Large workspaces (>1,000 reports or >500 MB) are not yet benchmarked.
- **Upstream stability:** `phomber` is at `0.0.2`; future versions may add `schema_version: "2.0"`, package `exports`, organization entity types, or privacy-audit artifacts (`docs/TODO.md`).
- **Node.js `node:sqlite` maturity:** Assumed optional/unreliable across all target environments and Node minor releases; our architecture defaults to zero-write in-memory indexing instead of relying on `search.sqlite`.
- **Archived Wiki Library (`library.json`):** Assumed optional/secondary; initial v0.1 tools focus on Gen2 `reports/<id>/investigation.json` investigations, with explicit `include_archives` deferred or flagged unsupported for evidence/citation tools.
- **Transitive dependency licenses:** Not audited in Phase 1 (deferred to Phase 2 `npm install` + license check).
