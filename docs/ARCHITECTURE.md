# Architecture: `phomber-mcp`

> **Current Status:** Phases 1, 2, 3A, 3B, 4, 5, and 6 are complete. Phase 7 (Testing and debugging) has **not** started.

## 1. Design Goals and Constraints

1. **Local-first & strictly read-only:** Never creates, modifies, locks, migrates, or deletes files inside the PH0MBER workspace.
2. **Standalone & decoupled:** Does not import upstream internal files, invoke `phomber` CLI subprocesses, or depend on the loopback wiki server running.
3. **Zero shell execution:** No `child_process`, `exec`, `spawn`, or shell invocation anywhere in production code.
4. **Zero network / zero paid AI APIs:** No outbound HTTP requests, no live reconnaissance, no DeepSeek dependency, no telemetry by default.
5. **Defensive boundary for AI agents:** Structured JSON outputs, strict Zod validation, configurable byte caps, sensitive-data redaction, and prompt-injection framing for untrusted external content.
6. **Cross-platform:** Identical behavior on Linux, macOS, and Windows (path normalization, case-insensitive filesystem safety, symlink/junction detection).
7. **Deterministic & testable:** Pure core modules, injectable filesystem/clock interfaces, fixture-based Vitest suites with zero live network or workspace mutation.

---

## 2. Dependency Evaluation (Verified 2026-12-22)

All versions and peer requirements below were verified directly via `npm view` on **2026-12-22**.

### Key Compatibility Findings

1. **MCP SDK v2 vs. v1:**
   - `@modelcontextprotocol/server` **`2.6.0`** (v2 modular official SDK) exports `.` and `./stdio`, requires `node >= 20`, has only **3 dependencies** (`zod ^4.2.0`, `@opentelemetry/api ~1.9.0`, `@modelcontextprotocol/core 2.6.0`), and supports Zod v4 natively via Standard Schema.
   - Legacy monolithic `@modelcontextprotocol/sdk` **`1.32.3`** pulls in **17 dependencies** (Express, Hono, CORS, Jose, PKCE, `express-rate-limit`, `zod-to-json-schema`, etc.) solely for HTTP/OAuth features this STDIO server does not use.
   - **Recommendation:** Use **`@modelcontextprotocol/server@2.6.0`** (note: `@opentelemetry/api` is a no-op stub unless an OTel SDK is registered, emitting zero telemetry). Keep a thin server adapter (`src/server/create-server.ts`) so switching or pinning remains trivial. During the Phase 2 spike, verify client compatibility with major MCP hosts (Claude Desktop, Cursor, Antigravity, MCP Inspector); fallback option is `@modelcontextprotocol/sdk@1.32.3`.

2. **TypeScript 7 vs. ESLint Ecosystem:**
   - npm `typescript@latest` is **`7.1.2`**.
   - However, `typescript-eslint@8.77.0` declares peerDependency `"typescript": ">=4.8.4 <6.1.0"`.
   - **Recommendation:** Pin **`typescript@^5.9.3`** (matches upstream `phomber`) or evaluate **`typescript@^6.0.3`** once all plugins confirm support. Do **not** adopt TypeScript 7.x until `typescript-eslint` widens its peer range.

3. **Node.js & `@types/node` Alignment:**
   - `vitest@5.1.2` requires `engines.node: "^22.12.0 || ^24.0.0 || >=26.0.0"`.
   - **Recommendation:** Set `engines.node: ">=22.12.0"` and pin `@types/node@^22.20.8` (lowest supported LTS baseline) so code never accidentally relies on Node 24/26-only APIs. Run CI against Node 22 and Node 24.

4. **Zod v4:**
   - `zod@4.6.7` is the latest stable release and satisfies `@modelcontextprotocol/server@2.6.0`'s `zod: "^4.2.0"` dependency.
   - Import from `zod/v4` if required by `@modelcontextprotocol/server` v2 typing; confirm in Phase 2 spike.

5. **Build Tooling:**
   - `tsc` (native TypeScript compiler) produces clean ESM output + `.d.ts` + source maps with zero bundler quirks, matching upstream `phomber`. `tsup@9.0.0` is available but unnecessary for a small Node-only CLI/server.

### Recommended `package.json` Dependency Matrix

| Package | Role | Recommended Spec | Verified Latest | Notes |
| --- | --- | --- | --- | --- |
| `@modelcontextprotocol/server` | Runtime | `^2.6.0` | `2.6.0` | Official modular MCP server SDK; exports `.` and `./stdio` |
| `zod` | Runtime | `^4.6.7` | `4.6.7` | Input/output/config/storage validation |
| `typescript` | Dev | `~5.9.3` | `7.1.2` (blocked by ESLint peer) | Matches upstream; compatible with `typescript-eslint@8.77.0` |
| `@types/node` | Dev | `^22.20.8` | `26.6.12` | Matches Node `>=22.12.0` engine floor |
| `vitest` | Dev | `^5.1.2` | `5.1.2` | Unit, contract, integration, and security tests |
| `@vitest/coverage-v8` | Dev | `^5.1.2` | `5.1.2` | Coverage reporting |
| `eslint` | Dev | `^10.17.0` | `10.17.0` | Static analysis |
| `typescript-eslint` | Dev | `^8.77.0` | `8.77.0` | Type-aware lint rules (`ts >=4.8.4 <6.1.0`) |
| `prettier` | Dev | `^3.10.3` | `3.10.3` | Code formatting |
| `tsx` | Dev | `^4.23.16` | `4.23.16` | Local dev execution only |

### Intentionally Excluded Dependencies

- `phomber` (no `exports` field; pulls in network/AI/PDF runtime code)
- `ajv` (Zod v4 covers schema validation with stronger TS inference; revisit only if exact JSON Schema draft-07 parity against upstream `schemas/investigation.schema.json` proves necessary in tests)
- `better-sqlite3` / `node:sqlite` (avoid native builds and Node experimental/write side effects; pure in-memory scan/index suffices for local workspaces)
- `express`, `hono`, `cors` (STDIO transport only in v1)
- Any HTTP client (`axios`, `undici`), shell wrapper (`execa`), or AI SDK

---

## 3. System Architecture Diagram

```mermaid
flowchart TD
    Client["MCP Client (AI Agent / Host)"] <-->|"JSON-RPC over STDIO (no logs on stdout)"| Transport["STDIO Transport (@modelcontextprotocol/server/stdio)"]
    Transport <--> Server["MCP Server Layer (src/server/)"]

    Server --> Config["Runtime Config (src/config/)"]
    Server --> Tools["Read-Only Tool Handlers (src/tools/)"]

    Tools --> List["list_reports"]
    Tools --> Search["search_reports"]
    Tools --> GetReport["get_report"]
    Tools --> GetEvidence["get_evidence"]
    Tools --> GetCitations["get_citations"]
    Tools --> Compare["compare_report_versions"]

    List & Search & GetReport & GetEvidence & GetCitations & Compare --> Services["Domain Services (src/domain/)"]

    Services --> Trust["Trust & Attribution Engine (mirrors upstream rules)"]
    Services --> Diff["Version & Cross-Report Diff Engine"]
    Services --> SearchIdx["In-Memory Search & Ranking Engine"]
    Services --> CitationResolver["Citation & Evidence Graph Resolver"]

    Services --> Security["Output Policy Layer (src/security/)"]
    Security --> Redact["Sensitive-Data Redactor"]
    Security --> Untrusted["Prompt-Injection Framing & Sanitizer"]
    Security --> Budget["Pagination & Response-Size Limiter"]

    Services --> Store["Read-Only Workspace Reader (src/workspace/)"]
    Store --> Sandbox["Path Sandbox (Allowlist + Symlink/Realpath Guard)"]
    Store --> HashVerify["Canonical JSON & SHA-256 Verifier"]
    Store --> Parse["Zod Schema Parser (investigation v1.0 / catalog v2)"]

    Sandbox -->|"Read-only fs.open / lstat / realpath"| Disk[("Local PH0MBER Workspace (~/.phomber or PHOMBER_HOME)")]
    Note["DENY: credentials.json, history.json, cache/, logs/, .write-lock, writes"] -.-> Sandbox
```

> **STDOUT Purity Rule:** Under STDIO transport, `stdout` carries **only** framed JSON-RPC messages. All diagnostic logs (when explicitly enabled via `PHOMBER_MCP_LOG_LEVEL`) write strictly to `stderr`.

---

## 4. Proposed Directory Structure

```text
phomber-mcp/
├── .github/
│   └── workflows/
│       └── ci.yml                  # Node 22/24 × ubuntu/macos/windows matrix
├── docs/
│   ├── UPSTREAM_ANALYSIS.md        # Phase 1 deliverable
│   ├── ARCHITECTURE.md             # Phase 1 deliverable
│   ├── MCP_TOOLS.md                # Phase 1 deliverable
│   ├── SECURITY.md                 # Phase 1 deliverable
│   └── ROADMAP.md                  # Phase 1 deliverable
├── src/
│   ├── index.ts                    # Executable entrypoint (#!/usr/bin/env node, STDIO bootstrap)
│   ├── config/
│   │   ├── env.ts                  # Parse/validate env vars & CLI flags with Zod
│   │   └── defaults.ts             # Safe defaults (redaction, byte limits, page caps)
│   ├── server/
│   │   ├── create-server.ts        # McpServer instantiation & tool registration
│   │   ├── envelope.ts             # Shared structured response & error envelope builder
│   │   └── logger.ts               # Structured stderr-only logger (default: silent/error)
│   ├── workspace/
│   │   ├── resolve-home.ts         # Cross-platform PHOMBER_HOME / ~/.phomber / %USERPROFILE%
│   │   ├── path-sandbox.ts         # Allowlist, ID regex, lstat/realpath/symlink/junction checks
│   │   ├── read-only-fs.ts         # Bounded file reads (max bytes, regular-file check, no writes)
│   │   ├── integrity.ts            # canonicalJSON(), contentHash(), findingFingerprint()
│   │   └── repository.ts           # Read-only loader for reports, revisions, snapshots, profiles
│   ├── schemas/
│   │   ├── upstream.ts             # Zod v4 schemas mirroring PH0MBER v1.0 & catalog v2
│   │   ├── common.ts               # Pagination, redaction mode, envelope, error schemas
│   │   └── tools.ts                # Input & output Zod schemas for all 6 tools
│   ├── domain/
│   │   ├── trust.ts                # assessFinding() (mirrors src/core/trust.ts logic)
│   │   ├── publications.ts         # Per-work publication attribution status helper
│   │   ├── identity.ts             # Seed handle vs discovered full name separation
│   │   ├── citations.ts            # Flatten & resolve AI block + ledger + footnote citations
│   │   ├── search.ts               # Pure in-memory multi-term search, filters, deterministic rank
│   │   ├── diff.ts                 # Revision & cross-report structured diff (findings/sections/meta)
│   │   └── catalog.ts              # Read-only profile version resolution & redirect follower
│   ├── security/
│   │   ├── redaction.ts            # Configurable secret/PII redaction engine
│   │   ├── prompt-safety.ts        # Untrusted-content wrapping, control-char/ZWJ stripping
│   │   └── size-budget.ts          # Byte-size accounting, deterministic truncation, warnings
│   └── tools/
│       ├── list-reports.ts
│       ├── search-reports.ts
│       ├── get-report.ts
│       ├── get-evidence.ts
│       ├── get-citations.ts
│       └── compare-report-versions.ts
├── tests/
│   ├── fixtures/
│   │   └── workspace/              # Synthetic multi-report PH0MBER workspace (zero real PII)
│   ├── unit/                       # redaction, prompt-safety, integrity, diff, search, trust
│   ├── security/                   # path traversal, symlinks, credentials.json block, oversized files
│   ├── tools/                      # Handler tests for all 6 tools (pagination, filters, errors)
│   └── e2e/
│       └── stdio.test.ts           # Spawn built dist/index.js over real STDIO MCP client
├── package.json
├── tsconfig.json
├── eslint.config.js
├── vitest.config.ts
├── LICENSE                         # MIT
├── README.md
└── CHANGELOG.md
```

---

## 5. Key Architectural Decisions

### 5.1 Pure Read-Only Workspace Reader (No Upstream Runtime Coupling)

Instead of calling upstream `Workspace`, `Catalog`, or `searchWorkspace`:

- Only read operations (`readdir`, `lstat`, `realpath`, `open`/`readFile` with `O_RDONLY` and bounded byte checks) are used.
- `profiles.json` is parsed directly (if present); if missing or corrupt, `phomber-mcp` degrades gracefully and still lists/reads `reports/<id>/investigation.json`.
- `.write-lock` presence does **not** crash reads immediately: `investigation.json` is replaced atomically via `rename` on POSIX/Windows (`src/workspace/index.ts:27-35`). Readers verify JSON validity and report `concurrent_write_in_progress: true` in metadata if `.write-lock` exists or if parsing fails transiently (with 1 bounded retry after 50 ms).
- `deleted/<id>.json` markers are respected (read-only) so any dangling directory matching a deleted ID is excluded.

### 5.2 Re-implementing Pure Upstream Semantics (Small, Auditable Core)

Only ~200 lines of pure deterministic upstream logic are mirrored and unit-tested against synthetic fixtures matching upstream's rules:

- `canonicalJSON` & `contentHash` (`src/core/trust.ts:5-17`)
- `findingFingerprint` & `assessFinding` (`src/core/trust.ts:36-58`)
- `safeArticleSections` eligibility filtering (`src/core/article.ts:115-132`)
- `publicationAttribution` read-only logic (`src/core/publications.ts:47-81`)
- `seedIsHandle` / `discoveredIdentity` summary (`src/core/identity.ts:5-54`)
- `validId` / `validPartialDate` (`src/workspace/index.ts:23`, `src/core/schema.ts:13-22`)

Mirroring these pure functions avoids any dependency on upstream's unexported internals, avoids write side effects, and lets us validate exact parity via shared test vectors.

### 5.3 In-Memory Search Index (Zero SQLite Side Effects)

- Default engine: `"in-memory-scan"` over validated reports loaded lazily with mtime+size keyed cache (invalidated automatically when upstream saves a new report).
- Supports AND/OR term matching, NFKC lowercase normalization, field-scoped filtering (`subject`, `findings`, `evidence`, `article`, `sources`), status/depth/date/profile filtering, deterministic BM25-like or weighted lexical scoring, and cursor pagination beyond upstream's 100-result cap.
- Zero writes to `search.sqlite` and zero native/experimental `node:sqlite` risk.

### 5.4 Configuration Contract (CLI Flags + Environment Variables)

All configuration is optional and validated at startup with Zod:

| Env Var | CLI Flag | Default | Purpose |
| --- | --- | --- | --- |
| `PHOMBER_HOME` | `--workspace <dir>` | OS default (`~/.phomber` / `%USERPROFILE%\.phomber`) | Workspace root override (validated to exist as a directory) |
| `PHOMBER_MCP_REDACTION` | `--redaction <mode>` | `standard` | `strict` \| `standard` \| `off` (explicit opt-out required for `off`) |
| `PHOMBER_MCP_MAX_RESPONSE_BYTES` | `--max-response-bytes <n>` | `65536` (64 KiB) | Soft/hard JSON payload cap (allowed range: `4096`–`524288`) |
| `PHOMBER_MCP_MAX_FILE_BYTES` | `--max-file-bytes <n>` | `16777216` (16 MiB) | Max single JSON file read from disk |
| `PHOMBER_MCP_DEFAULT_PAGE_SIZE` | `--page-size <n>` | `20` | Default pagination limit (max `100`) |
| `PHOMBER_MCP_INCLUDE_AI_PROSE` | `--include-ai-prose` | `true` | Whether `get_report` may include quarantined-filtered AI sections |
| `PHOMBER_MCP_ALLOW_RAW_EXCERPTS` | `--allow-raw-excerpts` | `false` | Permit raw unredacted excerpts when `redaction=off` |
| `PHOMBER_MCP_LOG_LEVEL` | `--log-level <level>` | `error` | `silent` \| `error` \| `warn` \| `info` (stderr only) |
| `PHOMBER_MCP_VERIFY_HASHES` | `--verify-hashes` | `true` | Verify SHA-256 of loaded revisions/snapshots |

No telemetry, analytics, or update-check env vars exist.

### 5.5 Cross-Platform Design

- Normalize paths strictly via `node:path` (`join`, `resolve`, `relative`, `isAbsolute`); compare resolved containment using `path.relative(rootReal, targetReal)` ensuring it does not start with `..` and is not absolute.
- On Windows (`win32`), handle case-insensitive drive/path comparisons consistently after `realpath.native()`.
- Treat Windows junctions and reparse points identically to POSIX symlinks (`lstat().isSymbolicLink()` + `realpath()` verification against expected canonical parent).
- Handle CRLF/LF cleanly when scanning excerpts and normalizing hashes (canonical JSON uses `JSON.stringify` without platform newlines).
- Never depend on POSIX file modes (`0o600`/`0o700`) for security assertions on Windows.

---

### 5.6 Phase 3A Implemented Workspace Layer

Phase 3A implemented the transport-independent, strictly read-only workspace reader without touching the MCP server surface:

- **`src/errors/workspace-error.ts`:** `WorkspaceError` and `WorkspaceErrorCode` (`INVALID_CONFIGURATION`, `WORKSPACE_NOT_FOUND`, `INVALID_REPORT_ID`, `INVALID_CONTENT_HASH`, `PATH_NOT_ALLOWED`, `UNSAFE_FILE_TYPE`, `REPORT_NOT_FOUND`, `FILE_TOO_LARGE`, `INVALID_ENCODING`, `INVALID_JSON`, `PERMISSION_DENIED`, `FILE_CHANGED`, `READ_FAILED`). All messages are static and sanitized (no absolute host paths, credentials, raw OS messages, or report contents).
- **`src/config/workspace.ts`:** `resolveWorkspaceConfig(input?, runtime?)` validates explicit `workspaceRoot`, `PHOMBER_HOME`, or injected/OS default `~/.phomber` (`%USERPROFILE%\.phomber` on Windows) plus optional `PHOMBER_MCP_MAX_FILE_BYTES` via Zod v4. Zero filesystem access at import time; never creates missing directories or mutates `process.env`.
- **`src/workspace/path-containment.ts`:** Upstream-aligned identifier validators (`REPORT_ID_PATTERN`, `CONTENT_HASH_PATTERN`), segment-aware `isStrictlyWithinDirectory()` using `path.relative()`, intermediate-directory and leaf `lstat` + `realpath` symlink/junction guards, and read-only `deleted/<id>.json` marker detection.
- **`src/workspace/read-only-fs.ts`:** `readBoundedJsonFile()` opens descriptors with `O_RDONLY` plus platform-supported `O_NOFOLLOW`/`O_NONBLOCK`, validates regular-file type and `dev`/`ino` continuity on the opened handle, reads in bounded 64 KiB chunks past `stat.size` to catch concurrent growth, checks `postStat` (`dev`, `ino`, `size`, `mtimeNs`), decodes UTF-8 strictly (`fatal: true, ignoreBOM: true`), closes handles in `finally`, and parses JSON as `unknown`. `listBoundedDirectoryNames()` streams `opendir` with a hard cap.
- **`src/workspace/reader.ts`:** `PhomberWorkspaceReader` exposes only four allowlisted methods (no generic `readFile(path)`):
  - `listReportIds(): Promise<readonly string[]>` (sorted, non-deleted, valid IDs with regular `investigation.json`)
  - `readInvestigation(reportId: string): Promise<unknown>`
  - `readRevision(reportId: string, revisionHash: string): Promise<unknown>`
  - `readSnapshot(reportId: string, snapshotHash: string): Promise<unknown>`

#### Input File Limits (Independent from MCP Response-Size Budget)

| File Type | Default Cap | Hard Config Cap | Justification |
| --- | --- | --- | --- |
| `investigation.json` | `16 MiB` | `32 MiB` | Upstream embeds up to 1.5 MB base64 portrait + 30 AI sections × 100 blocks × 6,000 chars |
| `revisions/<sha256>.json` | `16 MiB` | `32 MiB` | Full canonical `Investigation` snapshot |
| `snapshots/<sha256>.json` | `4 MiB` | `16 MiB` | Upstream caps HTTP responses at 2 MB (plus parsed PDF text) |
| `reports/` enumeration | `10,000` entries | `100,000` entries | Prevents unbounded memory buffering on huge directories |

Phase 3B layers Zod upstream schema validation, canonical SHA-256 integrity verification, and iterative JSON complexity checks on top of `PhomberWorkspaceReader` (see Section 5.7 and [DATA_MODEL.md](DATA_MODEL.md)). Output redaction, prompt-injection framing, response-size budgeting, and MCP tool registration are scheduled for Phase 4.

### 5.7 Phase 3B Implemented Data Adapter & Validation Layer

Phase 3B added a transport-independent, validated, read-only domain layer with zero direct filesystem imports and zero new runtime dependencies:

- **`src/security/json-complexity.ts`:** Iterative `assertJsonComplexity()`, `resolveJsonComplexityLimits()`, and `isPlainJsonObject()` with default limits (`maxDepth: 32`, `maxNodes: 50_000`, `maxArrayLength: 5_000`, `maxObjectKeys: 500`, `maxStringLength: 1_600_000`) and hard configurable ceilings.
- **`src/domain/integrity.ts`:** Iterative `canonicalJSON()`, `contentHash()`, `findingFingerprint()`, and `assertContentHash()` matching pinned upstream `src/core/trust.ts` semantics (UTF-16 code-unit sorting, `undefined` handling, `"__proto__"` safety), verified against independent reference vectors.
- **`src/domain/schemas/`:** Modular Zod v4 schemas (`common.ts`, `subject.ts`, `article.ts`, `investigation.ts`, `index.ts`) mirroring upstream Gen2 `schema_version: "1.0"` plus `validateInvestigationDocument()` referential integrity and article citation checks.
- **`src/adapters/phomber-adapter.ts`:** `PhomberDataAdapter` (`createPhomberAdapter()`) consuming `WorkspaceReaderPort` and returning iteratively deep-frozen `ValidatedInvestigation`, `ValidatedRevision`, and `ValidatedSnapshot` objects.
- **`src/errors/workspace-error.ts`:** Extended from 13 to 19 static, sanitized error codes (`UNSUPPORTED_SCHEMA_VERSION`, `SCHEMA_VALIDATION_FAILED`, `INTEGRITY_MISMATCH`, `REPORT_ID_MISMATCH`, `DOCUMENT_TOO_COMPLEX`, `INVALID_DOCUMENT_STRUCTURE`).

See [DATA_MODEL.md](DATA_MODEL.md) for the full pipeline diagram, schema discrepancies, complexity limits, and error code catalog.

### 5.8 Phase 4 Implemented MCP Server Integration Layer

Phase 4 transformed the minimal Phase 2 scaffold into an injectable, testable MCP server foundation without adding production investigation tools:

- **`src/config/server.ts`:** Immutable Zod v4 runtime configuration (`resolveServerConfig()`) combining workspace config, `PHOMBER_MCP_MAX_RESPONSE_BYTES` (default 64 KiB, range 1–512 KiB), JSON complexity limits, and `PHOMBER_MCP_LOG_LEVEL` (`silent | error | warn | info`).
- **`src/server/compose.ts`:** Explicit dependency composition (`createAppDependencies()`) bundling config, package metadata, `stderr` logger, `PhomberWorkspaceReader`, `PhomberDataAdapter`, and optional `ResponsePolicy` hook with zero workspace FS access on startup.
- **`src/server/register-tool.ts`:** Per-instance `ToolRegistry` and `registerReadOnlyTool()` enforcing unique names, non-empty metadata, Zod v4 input/output schemas, immutable read-only annotations, `ctx.mcpReq.signal` cancellation, response budgeting, sanitized error mapping, and privacy-safe logging.
- **`src/server/response.ts`:** `formatToolSuccess()` with Phase 6 `ResponsePolicy` hook, strict schema validation, full-envelope UTF-8 byte accounting (counting duplicated `text` + `structuredContent`), and compact `RESPONSE_TOO_LARGE` error fallback (never truncating JSON).
- **`src/errors/mcp-error-mapper.ts`:** Exhaustive mapping of all 19 `WorkspaceErrorCode` values plus `RESPONSE_TOO_LARGE`, `OUTPUT_VALIDATION_FAILED`, `REQUEST_CANCELLED`, and `INTERNAL_ERROR` to static, sanitized `ToolErrorResult` payloads.
- **`src/server.ts`, `src/tools/server-info.ts`, `src/index.ts`:** Refactored server factory (`createServerInstance()` / `createServer()`), `server_info` migrated onto `registerReadOnlyTool()`, and clean signal-listener teardown in `src/index.ts`.

See [MCP_INTEGRATION.md](MCP_INTEGRATION.md) for the lifecycle, error table, configuration contract, and Phase 5 guidelines.

### 5.9 Phase 5 Implemented Investigation Tools & Domain Services

Phase 5 registered all six read-only investigation tools alongside `server_info` (7 production tools total), consuming `PhomberDataAdapter` exclusively with zero direct filesystem access from handlers:

- **Revision discovery extension:** Added `listBoundedFileNames()` (`src/workspace/read-only-fs.ts`), `listRevisionHashes()` (`src/workspace/reader.ts` and `src/adapters/phomber-adapter.ts`, optional on `WorkspaceReaderPort`). Lists containment-safe `<sha256>.json` filenames without reading contents (`integrity_verified_on_list: false`).
- **Shared pagination (`src/utils/pagination.ts`):** Opaque base64url cursors `{ v: 1, o, f }` bound via SHA-256 prefix to tool name and normalized filters/sort/report — zero paths or PII inside cursors.
- **Minimum output privacy (`src/security/output-privacy.ts`):** `sanitizeText()` (strips ANSI/control/invisible/bidi chars and masks private keys, Bearer tokens, common API keys, emails, and conservative phone patterns **before** truncation) and `sanitizeUrl()` (`http:`/`https:` only, strips userinfo, masks secret query params).
- **Domain services (`src/domain/`):** `trust.ts`, `report-service.ts`, `evidence-service.ts`, `citations-service.ts`, `search-service.ts` (sequential pure in-memory NFKC literal search, no regex/SQLite/caches), and `diff-service.ts` (same-report canonical diff distinguishing value, metadata, and evidence-link changes).
- **Tool modules (`src/tools/`):** `list-reports.ts`, `get-report.ts`, `get-evidence.ts`, `get-citations.ts`, `search-reports.ts`, `compare-report-versions.ts`, plus `server-info.ts`.

See [EXAMPLES.md](EXAMPLES.md) and [MCP_TOOLS.md](MCP_TOOLS.md) for verified synthetic examples and contracts.

### 5.10 Phase 6 Implemented Security & Privacy Hardening

- **Centralized privacy policy (`src/security/privacy-policy.ts`):** Immutable server-side `standard` (default) and `strict` modes (no `off`/unredacted mode; tool args cannot weaken policy), session-scoped HMAC-SHA256 `rpt_<16hex>` opaque report refs (`SessionReportRefCodec`, bounded at 10,000 entries), and iterative non-mutating `createDefenseInDepthResponsePolicy()`.
- **Output & URL sanitization (`src/security/output-privacy.ts`):** Expanded masking for private keys, data URLs, auth/cookie headers, JWTs, API keys, kv secrets, plain/encoded emails, phone/`tel:` URIs, and local Windows/POSIX paths; native URL fragment/decoded-path inspection and `originOnly` support in `strict` mode.
- **Search, diff, and Crossref protections:** Pre-index search sanitization with redaction-marker stripping; independent before/after diff sanitization; conservative Crossref publication quarantine (`unverified-publication-attribution`) in `src/domain/trust.ts`.
- **HMAC cursors & `ResourceGuard`:** `computeCursorBindingHash()` binds cursors via per-session HMAC-SHA256 (incl. `privacy_mode`); `src/server/resource-guard.ts` enforces concurrency (default 4), per-minute rate (default 120), and timeout (default 15s) returning `RATE_LIMITED` / `REQUEST_TIMEOUT`.

See [PRIVACY.md](PRIVACY.md) and [SECURITY.md](SECURITY.md) for full details and explicit limitations.

---

## 6. Testing Strategy

| Layer | Tooling | Scope & Key Assertions |
| --- | --- | --- |
| **Unit tests** | Vitest (`tests/unit/`) | `canonicalJSON`/`contentHash` parity with upstream vectors, `assessFinding` stale-review detection, `publicationAttribution` anti-co-author-assembly, redaction patterns (email/phone/API keys/street addresses), prompt-safety sanitizer, pagination cursors, size-budget truncation, diff engine |
| **Security tests** | Vitest (`tests/security/`) | Path traversal (`../`, URL-encoded `%2e%2e`, Windows `..\\`), symlinks/junctions escaping `reports/`, hard denial of `credentials.json`, `history.json`, `cache/`, oversized JSON files, invalid report IDs, malformed/corrupt JSON isolation, ReDoS resistance, prompt-injection payloads in excerpts/titles/URLs |
| **Tool contract tests** | Vitest (`tests/tools/`) | Every tool validated against input & output Zod schemas, pagination determinism & cursor expiry/tampering, error envelope shape, redaction modes, portrait `data_url` omission, response-byte-limit enforcement |
| **End-to-end STDIO tests** | Vitest + MCP client (`tests/e2e/`) | Spawns `node dist/index.js --workspace <fixture>` over real STDIO; verifies `initialize`, `tools/list`, read-only `annotations`, all 6 `tools/call` invocations, `stdout` contains strictly valid JSON-RPC (zero stray logs), and workspace directory mtime/contents remain byte-identical before & after |
| **Cross-platform CI** | GitHub Actions | `ubuntu-latest`, `macos-latest`, `windows-latest` × Node `22`, `24`; `typecheck`, `lint`, `test`, `build`, `npm pack --dry-run` |

### Fixture Discipline

- All tests use **100% synthetic data** (fictional names like `"Avery Example"`, reserved domains `example.com` / `example.org`, fake handles, synthetic SHA-256 hashes).
- Zero real personal data, zero live HTTP calls, zero paid AI calls.

---

## 7. npm Distribution Strategy

- Package name: `phomber-mcp` (verify availability prior to publishing).
- License: `MIT`.
- `"type": "module"`, `"bin": { "phomber-mcp": "dist/index.js" }`, `"files": ["dist", "README.md", "LICENSE", "CHANGELOG.md"]`.
- `prepublishOnly`: runs `typecheck`, `lint`, `test`, `build`, and tarball sanity check (`npm pack --dry-run` confirming no fixtures/docs/secrets leak if excluded, or keeping lightweight README/LICENSE).
- Supports `npx -y phomber-mcp` and global `npm install -g phomber-mcp`.
- Executable shebang `#!/usr/bin/env node` with POSIX executable mode preserved on build.
- **No `postinstall` scripts** (supply-chain hygiene).
