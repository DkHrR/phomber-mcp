# Changelog

All notable changes to `phomber-mcp` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versioning follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-24

### Added

- Standalone, local-first, strictly read-only STDIO MCP server using `@modelcontextprotocol/server` v2 and `zod` v4.
- Secure workspace reader (`src/workspace/`) with allowlisted paths, `O_RDONLY` (+ POSIX `O_NOFOLLOW`/`O_NONBLOCK`), symlink/junction rejection, single hard-link policy (`nlink === 1n`), bounded reads, single-pass `listReportIds()` parent verification, and fatal UTF-8 validation.
- Validated Gen2 data adapter (`src/adapters/phomber-adapter.ts`) with iterative JSON complexity caps, canonical SHA-256 verification, modular Zod v4 schemas (`schema_version: "1.0"`), and deep-frozen domain outputs.
- Seven read-only MCP tools: `server_info`, `list_reports`, `get_report`, `get_evidence`, `get_citations`, `search_reports`, and `compare_report_versions`.
- Centralized server-side `PrivacyPolicy` (`standard` default and `strict`, with no unredacted/`off` mode), session-scoped opaque `rpt_<16hex>` report tokens, pre-index search sanitization, conservative Crossref publication quarantine (including findings without evidence rows), and defense-in-depth `ResponsePolicy`.
- HMAC-SHA256 bound opaque pagination cursors and local `ResourceGuard` (concurrency, sliding per-minute rate, and timely `REQUEST_TIMEOUT` / `REQUEST_CANCELLED` delivery via `raceWithAbort()` while holding leases until work settles).
- CLI-only production build (`tsconfig.build.json` omitting unused `.d.ts`/`.map` files), tarball smoke test (`scripts/smoke-install.mjs`) checking all packaged Markdown relative links, synthetic benchmark harness (`scripts/benchmark.mjs`), and reproducible 3-report synthetic demo (`scripts/demo-workspace.mjs` with exclusive directory creation and strict marker validation).
- GitHub Actions CI matrix workflow (`.github/workflows/ci.yml`), issue/PR templates, root documentation (`README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `THIRD_PARTY_NOTICES.md`), and detailed guides under `docs/`.

### Fixed (Pre-release Review)

- Prevented `demo:setup` from deleting existing directories and tightened `demo:clean` marker/symlink/hard-link checks.
- Applied review and Crossref attribution quarantine checks to source-backed findings without linked evidence rows.
- Included `findingIds` in citation deduplication so distinct findings sharing source/preview/empty evidence stay individually retrievable.
- Enforced consistent Crossref publication quarantine in `search_reports` `findings` scope by default (`exclude_rejected: false` preserves explicit review).
- Fixed CI `min-prod-runtime` tarball directory creation and asserted a single packed tarball.
- Removed broken links to checkout-only files across packaged guides and documented strict-mode search matching limits.

### Verified

- Automated suites: `25` test files, `139 / 139` tests passing (`98.25%` lines, `95.06%` branches, `100.00%` functions); `0` vulnerabilities reported by `npm audit` and `npm audit --omit=dev`.
- Hosted GitHub Actions CI passed all 7 jobs (`ubuntu-latest`, `macos-latest`, `windows-latest` × Node `22` / `24`, plus `Production minimum runtime (Node 22.12.0)`).
- Live strict-mode MCP acceptance run completed by user in **Antigravity App `2.43.0` with Gemini Helium** (pre-release build, all 7 tools verified against synthetic Project Helios demo).
