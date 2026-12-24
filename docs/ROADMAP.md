# Implementation Roadmap: `phomber-mcp`

> **Current Status:** All 10 phases are implemented and verified. Public repository `https://github.com/DkHrR/phomber-mcp` is live with all 7 hosted GitHub Actions CI jobs passing; `v0.1.0` release metadata is prepared for npm publication.

## 1. Ten-Phase Roadmap

```mermaid
flowchart LR
    P1["Phase 1: Research & Architecture (Complete)"] --> P2["Phase 2: Project Scaffolding (Complete)"]
    P2 --> P3A["Phase 3A: Secure Workspace Reader (Complete)"]
    P3A --> P3B["Phase 3B: Validated Data Adapter (Complete)"]
    P3B --> P4["Phase 4: MCP Server Integration (Complete)"]
    P4 --> P5["Phase 5: Six Investigation Tools (Complete)"]
    P5 --> P6["Phase 6: Security & Privacy Hardening (Complete)"]
    P6 --> P7["Phase 7: Testing & Debugging (Complete)"]
    P7 --> P8["Phase 8: AI Agent Compatibility (Complete)"]
    P8 --> P9["Phase 9: Documentation (Complete)"]
    P9 --> P10["Phase 10: Release Preparation (Local RC Ready)"]
```

### Phase 1 — Research and architecture (Complete)

- [x] Clone and inspect upstream `s41r4j/phomber` at commit `94ffbeb72d2efaefc476fe7f13d167f981d26a1b` (`v0.0.2`).
- [x] Confirm no existing MCP integration and no npm `exports` map.
- [x] Document storage layout, schemas, trust/citation model, licensing, and export capabilities.
- [x] Evaluate latest stable npm dependencies and flag `typescript@7` / `typescript-eslint@8` compatibility constraint.
- [x] Produce [UPSTREAM_ANALYSIS.md](UPSTREAM_ANALYSIS.md), [ARCHITECTURE.md](ARCHITECTURE.md), [MCP_TOOLS.md](MCP_TOOLS.md), [SECURITY.md](SECURITY.md), and [ROADMAP.md](ROADMAP.md).

### Phase 2 — Project scaffolding (Complete)

- [x] Initialize `package.json` (`private: true`, MIT, Node `>=22.12.0`, native ESM), `package-lock.json`, `tsconfig.json`, `tsconfig.build.json`, ESLint flat config, Prettier, Vitest, `.gitignore`, `.editorconfig`, and `LICENSE`.
- [x] Install official modular MCP SDK v2 (`@modelcontextprotocol/server` + dev `@modelcontextprotocol/client`), `zod` v4, TypeScript `~5.9.3`, `@types/node` (Node 22 line), Vitest + V8 coverage, ESLint 10, `typescript-eslint` 8, Prettier, and `tsx` with zero peer conflicts.
- [x] Implement minimal modular server with temporary read-only `server_info` diagnostic tool.
- [x] Verify real STDIO handshake, discovery, invocation, malformed input handling, unknown tool rejection, and clean child-process exit via `@modelcontextprotocol/client` v2.
- [x] Document local workflow and troubleshooting in [DEVELOPMENT.md](DEVELOPMENT.md).

### Phase 3A — Secure workspace reader (Complete)

- [x] Typed runtime workspace configuration (`src/config/workspace.ts`) supporting explicit root, `PHOMBER_HOME`, injected/OS default `~/.phomber`, and optional `PHOMBER_MCP_MAX_FILE_BYTES`.
- [x] Structured, transport-independent `WorkspaceError` model (`src/errors/workspace-error.ts`) with zero path/secret leakage.
- [x] Dedicated path-containment module (`src/workspace/path-containment.ts`) with upstream ID/hash validation, segment-aware containment, symlink/Windows junction rejection, single hard-link policy (`nlink === 1n`), and deleted-marker checks.
- [x] Handle-based bounded read-only reader (`src/workspace/read-only-fs.ts`) using `O_RDONLY` (+ POSIX `O_NOFOLLOW`/`O_NONBLOCK`), single bounded buffer allocation, non-masking handle-close handling, `postStat` change detection, fatal UTF-8 decode, and `unknown` JSON parsing.
- [x] Strictly allowlisted `PhomberWorkspaceReader` (`src/workspace/reader.ts`) with `listReportIds()`, `readInvestigation()`, `readRevision()`, and `readSnapshot()`.

### Phase 3B — Validated data adapter (Complete)

- [x] Verified upstream Gen2 contracts and schema/type/persistence discrepancies at commit `94ffbeb72d2efaefc476fe7f13d167f981d26a1b`.
- [x] Generated independent reference vectors directly from pinned upstream `src/core/trust.ts` (`tests/fixtures/upstream-reference-vectors.json`).
- [x] Implemented iterative JSON complexity validator (`src/security/json-complexity.ts`) with cycle tracking and configurable ceilings.
- [x] Implemented iterative `canonicalJSON()`, `contentHash()`, `findingFingerprint()`, and `assertContentHash()` (`src/domain/integrity.ts`).
- [x] Implemented modular Zod v4 schemas (`src/domain/schemas/`) with `validateInvestigationDocument()` referential integrity and article citation checks.
- [x] Implemented `PhomberDataAdapter` (`src/adapters/phomber-adapter.ts`) returning iteratively deep-frozen domain results over `WorkspaceReaderPort`.
- [x] Extended `WorkspaceError` to 19 sanitized error codes and documented the model in [DATA_MODEL.md](DATA_MODEL.md).

### Phase 4 — MCP server integration (Complete)

- [x] Immutable server runtime configuration (`src/config/server.ts`) supporting `PHOMBER_HOME`, `PHOMBER_MCP_MAX_RESPONSE_BYTES`, input size limits, complexity limits, and `PHOMBER_MCP_LOG_LEVEL`.
- [x] Explicit dependency composition layer (`src/server/compose.ts`) with zero workspace FS access during startup.
- [x] Refactored server factory (`src/server.ts`) supporting injected dependencies, isolated instances, and optional test-only registrars (`server_info` remains the sole production tool).
- [x] Type-safe read-only tool registration helper (`src/server/register-tool.ts`) with per-instance `ToolRegistry`, duplicate rejection, Zod v4 validation, read-only annotations, `ctx.mcpReq.signal` cancellation, and privacy-safe logging.
- [x] Exhaustive sanitized MCP error mapper (`src/errors/mcp-error-mapper.ts`) covering all 19 `WorkspaceErrorCode` values plus `RESPONSE_TOO_LARGE`, `OUTPUT_VALIDATION_FAILED`, `REQUEST_CANCELLED`, and `INTERNAL_ERROR`.
- [x] Shared response formatter (`src/server/response.ts`) with full-envelope UTF-8 byte budgeting, no mid-JSON truncation, and a `ResponsePolicy` hook for Phase 6.
- [x] Hardened ANSI/control-char-sanitizing `stderr` logger (`src/utils/logger.ts`) and clean signal-listener teardown in `src/index.ts`.
- [x] Direct in-process `InMemoryTransport` integration suite (including a test-only tool exercising the full adapter pipeline) and STDIO subprocess verification.
- [x] Documented server integration architecture in [MCP_INTEGRATION.md](MCP_INTEGRATION.md).

### Phase 5 — Six investigation tools (Complete)

- [x] Applied Phase 4 corrective fixes in `src/server/register-tool.ts` (`INVALID_INPUT` local fallback + `isAbortCancellation()` for legitimate `REQUEST_CANCELLED` handling) and `src/errors/mcp-error-mapper.ts` (`ToolApplicationError`, `INVALID_INPUT`, `INVALID_CURSOR`).
- [x] Extended `PhomberWorkspaceReader` and `PhomberDataAdapter` with containment-safe `listRevisionHashes()` (`listBoundedFileNames()`).
- [x] Built shared opaque bound pagination (`src/utils/pagination.ts`), minimum output privacy helpers (`src/security/output-privacy.ts`), and domain services (`trust.ts`, `report-service.ts`, `evidence-service.ts`, `citations-service.ts`, `search-service.ts`, `diff-service.ts`).
- [x] Implemented and registered all six read-only investigation tools alongside `server_info` (7 production tools total): `list_reports`, `get_report`, `get_evidence`, `get_citations`, `search_reports`, `compare_report_versions`.
- [x] Verified end-to-end agent discovery workflow over both `InMemoryTransport` and compiled STDIO subprocess with zero secret leakage and byte-identical workspace manifests.
- [x] Documented live synthetic tool examples in [EXAMPLES.md](EXAMPLES.md).

### Phase 6 — Security and privacy hardening (Complete)

- [x] Centralized immutable server-side privacy policy (`src/security/privacy-policy.ts`) with strictly `standard` (default) and `strict` modes (no `off`/unredacted mode; tool args cannot weaken policy), session-scoped HMAC opaque `rpt_<16hex>` report refs (`SessionReportRefCodec`), and non-mutating defense-in-depth `ResponsePolicy`.
- [x] Strengthened `src/security/output-privacy.ts` (`sanitizeText` & `sanitizeUrl`) covering private keys, data URLs, auth/cookie headers, JWTs, expanded API key prefixes, key-value secret assignments, encoded emails (`%40`, `&#64;`, `&#x40;`, `&commat;`), `tel:` URIs, local Windows/POSIX paths, URL fragments/decoded paths, and `originOnly` mode.
- [x] Enforced privacy across all five domain services (`report-service.ts`, `evidence-service.ts`, `citations-service.ts`, `search-service.ts`, `diff-service.ts`), including pre-index search sanitization, redaction-marker stripping before matching, conservative Crossref publication quarantine (`unverified-publication-attribution`), and strict-mode omission/minimization.
- [x] Added HMAC-SHA256 cursor binding (bound to session key + tool + filters + `privacy_mode`) and lightweight local `ResourceGuard` (`src/server/resource-guard.ts`) enforcing concurrency, per-minute rate, and per-request timeout limits (`RATE_LIMITED`, `REQUEST_TIMEOUT`).
- [x] Added defensive privacy regression suite (`tests/unit/privacy-regression.test.ts`), unit tests (`privacy-policy.test.ts`, `resource-guard.test.ts`), branch-coverage expansion, and dual-mode (`standard` + `strict`) STDIO end-to-end verification.
- [x] Published [PRIVACY.md](PRIVACY.md) and updated security, architecture, integration, tool, development, and example documentation.

### Phase 7 — Testing and debugging (Complete)

- [x] Audited codebase & fixed 8 defects/issues (citation 300-char dedup collision, filter-scoped `quarantined_count`, double-counted AI limitation redactions, direct `diff-service.ts` `finding.field` sanitization, post-load abort checks, formatted error code logging, single-pass `listReportIds()` directory verification, CLI-only tarball build).
- [x] Verified actual transitive Node.js engine requirements (prod `>=20` / floor `>=22.12.0`; dev tooling `>=22.18.0` on Node 22) in [COMPATIBILITY.md](COMPATIBILITY.md).
- [x] Authored least-privilege GitHub Actions workflow `.github/workflows/ci.yml` (`ubuntu`, `windows`, `macos` × Node `22`, `24`, plus `22.12.0` prod-only smoke job — not yet executed on GitHub).
- [x] Expanded regression, session-isolation, resource-lease, SDK validation-error, and cross-platform filesystem tests ([TESTING.md](TESTING.md)); enforced coverage thresholds in `vitest.config.ts`.
- [x] Built self-contained tarball smoke test (`scripts/smoke-install.mjs`, zero dev deps, zero `DEP0190`) and local 10 / 100 / 1,000-report benchmark harness (`scripts/benchmark.mjs`, [BENCHMARKS.md](BENCHMARKS.md)).
- [x] Added `test:unit`, `test:integration`, `test:smoke`, `benchmark`, and `check:release` npm scripts.

### Phase 8 — AI agent compatibility (Complete)

- [x] Fixed timely `REQUEST_TIMEOUT` / `REQUEST_CANCELLED` delivery via `raceWithAbort()` in `src/server/register-tool.ts` while retaining the `ResourceGuard` lease until underlying work genuinely settles.
- [x] Created reproducible synthetic demo workspace scripts (`demo:setup`, `demo:verify`, `demo:clean` in `scripts/demo-workspace.mjs`) with 3 reports, conflicting roles, rejected namesake, stale review, Crossref quarantine, 2 valid revisions + 1 corrupt revision, and dummy sentinels.
- [x] Generated isolated Antigravity `.demo/.agents/mcp_config.json` (`strict` default) plus `.demo/mcp_config.standard.json` without modifying global MCP configs.
- [x] Polished tool descriptions for `list_reports`, `get_report`, `get_citations`, and `search_reports` (strict-mode opaque tokens, `integrity_verified_on_list: false`, Crossref quarantine, empty strict search echoes).
- [x] Added `tests/integration/phase8-demo.test.ts` verifying demo lifecycle under paths with spaces, STDIO execution, and session-restart opaque token invalidation.
- [x] Created [AGENT_INTEGRATION.md](AGENT_INTEGRATION.md), [ANTIGRAVITY.md](ANTIGRAVITY.md), [DEMO.md](DEMO.md), and [HOST_COMPATIBILITY.md](HOST_COMPATIBILITY.md).
- [x] User-observed live strict-mode acceptance run passed in **Antigravity App `2.43.0` with Gemini Helium** (all 7 tools verified against synthetic Project Helios demo).

### Phase 9 — Documentation (Complete)

- [x] Created root [README.md](../README.md), [CONTRIBUTING.md](../CONTRIBUTING.md), [SECURITY.md](../SECURITY.md), [CHANGELOG.md](../CHANGELOG.md), and [docs/README.md](README.md) documentation index.
- [x] Added GitHub community templates (`.github/ISSUE_TEMPLATE/bug_report.yml`, `feature_request.yml`, `.github/PULL_REQUEST_TEMPLATE.md`).
- [x] Updated compatibility, Antigravity, development, and roadmap docs to reflect live Antigravity App `2.43.0` strict-mode verification accurately without overclaiming other hosts/modes/OSes.
- [x] Added `README.md` to `package.json` `files` allowlist and audited all local Markdown links, JSON examples, npm script references, and tarball contents.

### Phase 10 — Release preparation (Local RC Ready — Publication Pending Authorization)

- [x] Final repository audit (zero leaked secrets, zero machine paths, zero unused runtime deps, zero `console.*` calls in `src/`).
- [x] Fixed Phase 9 review findings: packaged `docs/`, `SECURITY.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, and `THIRD_PARTY_NOTICES.md` so all `README.md` relative links resolve inside the installed npm tarball; added isolated `demo:start` script; preserved `"private": true`; added verbatim upstream MIT notice in `THIRD_PARTY_NOTICES.md`.
- [x] Checked public npm registry read-only: `phomber-mcp` returned HTTP `404` (not found / unclaimed as of 2026-12-24; re-verify before publishing).
- [x] Upgraded `.github/workflows/ci.yml` to `actions/checkout@v7` and `actions/setup-node@v7` (matching upstream `s41r4j/phomber`).
- [x] Added `.gitattributes`, updated `.gitignore`, improved `package.json` description/keywords, and authored [RELEASING.md](RELEASING.md) with draft `v0.1.0` release notes.
- [x] Prepared local upstream issue/PR/docs-patch drafts (outside repo in release-preparation bundle) validated against upstream commit `94ffbeb72d2efaefc476fe7f13d167f981d26a1b`.
- [x] Created public GitHub repository `https://github.com/DkHrR/phomber-mcp`, enabled Private Vulnerability Reporting, pushed `main`, and passed all 7 hosted CI jobs (`ubuntu-latest`, `macos-latest`, `windows-latest` × Node `22`/`24`, plus Node `22.12.0`).
- [ ] Complete authorized npm publication of `phomber-mcp@0.1.0`, tag `v0.1.0`, and create GitHub Release `v0.1.0`.

---

## 2. Explicit Non-Goals (Out of Scope)

- Triggering `phomber find`, live OSINT reconnaissance, scraping, or standalone scanners (`email`, `number`, `ip`, `whois`, `dns`, `mac`, `username`).
- Creating, editing, deleting, or recording analyst reviews in PH0MBER reports (strictly read-only).
- Calling DeepSeek or any paid AI API.
- Starting or proxying PH0MBER's loopback HTTP wiki server.
- Serving remote/multi-user HTTP/SSE MCP transports with authentication (STDIO local-first only in `v0.1.0`).
- Bundling or invoking historical Python PH0MBER code (GPLv3).
