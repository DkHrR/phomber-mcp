# Changelog

All notable changes to `phomber-mcp` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versioning follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased] — 0.1.0

### Added

- Standalone, local-first, strictly read-only STDIO MCP server using `@modelcontextprotocol/server` v2 and `zod` v4.
- Secure workspace reader (`src/workspace/`) with allowlisted paths, `O_RDONLY` (+ POSIX `O_NOFOLLOW`/`O_NONBLOCK`), symlink/junction rejection, single hard-link policy (`nlink === 1n`), bounded reads, single-pass `listReportIds()` parent verification, and fatal UTF-8 validation.
- Validated Gen2 data adapter (`src/adapters/phomber-adapter.ts`) with iterative JSON complexity caps, canonical SHA-256 verification, modular Zod v4 schemas (`schema_version: "1.0"`), and deep-frozen domain outputs.
- Seven read-only MCP tools: `server_info`, `list_reports`, `get_report`, `get_evidence`, `get_citations`, `search_reports`, and `compare_report_versions`.
- Centralized server-side `PrivacyPolicy` (`standard` default and `strict`, with no unredacted/`off` mode), session-scoped opaque `rpt_<16hex>` report tokens, pre-index search sanitization, conservative Crossref publication quarantine, and defense-in-depth `ResponsePolicy`.
- HMAC-SHA256 bound opaque pagination cursors and local `ResourceGuard` (concurrency, sliding per-minute rate, and timely `REQUEST_TIMEOUT` / `REQUEST_CANCELLED` delivery via `raceWithAbort()` while holding leases until work settles).
- CLI-only production build (`tsconfig.build.json` omitting unused `.d.ts`/`.map` files), tarball smoke test (`scripts/smoke-install.mjs`), synthetic benchmark harness (`scripts/benchmark.mjs`), and reproducible 3-report synthetic demo (`scripts/demo-workspace.mjs`).
- GitHub Actions CI matrix workflow (`.github/workflows/ci.yml`), issue/PR templates, root documentation (`README.md`, `CONTRIBUTING.md`, `SECURITY.md`), and detailed guides under `docs/`.

### Verified

- Live strict-mode MCP acceptance run completed by user in **Antigravity App `2.43.0` with Gemini Helium** (all 7 tools verified against synthetic Project Helios demo).
- Automated suites: 25 test files, 136 tests passing; Windows 10 x64 / Node `v24.14.1`; `0` vulnerabilities reported by `npm audit` and `npm audit --omit=dev`.
