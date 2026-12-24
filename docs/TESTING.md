# Testing Guide: `phomber-mcp`

## 1. Test Architecture

| Layer | Location | Scope |
| --- | --- | --- |
| **Unit & regression** | `tests/unit/` | Config, metadata, logger, error mapper, JSON complexity, integrity vectors, Zod schemas, path containment, bounded read-only FS, pagination, output privacy, privacy policy, `ResourceGuard`, `ToolRegistry`, domain services, Phase 6 privacy regression suite, Phase 7 defect/session/lease regressions |
| **Integration** | `tests/integration/` | Real `PhomberWorkspaceReader` + `PhomberDataAdapter`, cross-platform paths (spaces, Unicode, read-only files, junctions), in-process `InMemoryTransport`, compiled STDIO subprocess (`standard` & `strict` modes + missing `PHOMBER_HOME`) |
| **Tarball smoke test** | `scripts/smoke-install.mjs` | Packs tarball, installs `--omit=dev` into a fresh temp consumer project, verifies zero dev deps / zero `.d.ts`/`.map` / zero repo paths, invokes all 7 tools via raw JSON-RPC STDIO in both `standard` and `strict` modes |
| **Benchmarks** | `scripts/benchmark.mjs` | Synthetic 10 / 100 / 1,000-report workspaces reporting `p50`, `p95`, `max`, RSS, heap, and response bytes (kept separate from routine `npm test`) |

All tests use **100% synthetic data** inside isolated temp directories and never access real PH0MBER workspaces.

## 2. Local Commands

| Command | Purpose |
| --- | --- |
| `npm run test:unit` | Run unit tests (`tests/unit`) |
| `npm run test:integration` | Run integration tests (`tests/integration`) |
| `npm test` | Run all Vitest suites |
| `npm run test:coverage` | Run Vitest with V8 coverage and enforce thresholds |
| `npm run test:smoke` | Pack & test production-only tarball over STDIO |
| `npm run benchmark` | Run local synthetic performance benchmark (`--strict` optional) |
| `npm run check` | `typecheck`, `lint`, `format:check`, `build`, `test` |
| `npm run check:release` | `check` + `test:coverage` + `test:smoke` + `npm pack --dry-run` |

## 3. Coverage Thresholds (`vitest.config.ts`)

- Global (excluding pure barrel `index.ts` files and `src/index.ts` bootstrap): `lines >= 90%`, `branches >= 85%`, `functions >= 95%`, `statements >= 90%`.
- Security-critical (`src/security/**/*.ts`, `src/workspace/path-containment.ts`, `src/workspace/read-only-fs.ts`): `lines >= 95%`, `branches >= 90%`.

## 4. Phase 7 Defects Found & Corrected

1. **Citation 300-char dedup collision (`src/domain/citations-service.ts`):** `dedupKey` previously hashed the truncated 300-character preview; distinct citations sharing a prefix silently collapsed. Fixed to hash the full sanitized text.
2. **Filter-unscoped `quarantined_count` (`src/domain/citations-service.ts`):** `quarantined_count` previously counted quarantined citations across the whole report even when filtered by `origin`/`finding_id`/`evidence_id`/`source_id`. Moved counting after filters.
3. **Double-counted AI limitation redactions (`src/domain/report-service.ts`):** `doc.ai.limitations` was sanitized twice (top-level `limitations` + `article_outline.limitations`), inflating `redacted_count`. Now sanitized once and reused.
4. **Unsanitized `finding.field` in direct diff calls (`src/domain/diff-service.ts`):** `ChangeEntry.summary` interpolated `finding.field` directly (relying only on MCP `ResponsePolicy`). Now calls `sanitizeText(field, 60)` directly inside `diff-service.ts`.
5. **Missing post-load cancellation checks:** Added `if (signal.aborted)` checks after async loads in `report-service.ts`, `evidence-service.ts`, `citations-service.ts`, and `diff-service.ts`.
6. **Opaque error code omitted on formatted errors (`src/server/register-tool.ts`):** Logs now include the sanitized error code (`RESPONSE_TOO_LARGE` / `OUTPUT_VALIDATION_FAILED`) instead of a generic message.
7. **Redundant directory validation overhead (`src/workspace/reader.ts` + `path-containment.ts`):** `listReportIds()` previously re-verified `workspaceRoot`, `reports/`, and `deleted/` on every report directory. Now verifies those directories once per `listReportIds()` call (zero cross-request caching), cutting 1,000-report latency by ~47–58%.
8. **CLI tarball bloat (`tsconfig.build.json`) & smoke `DEP0190` warning (`scripts/smoke-install.mjs`):** Disabled `.d.ts`/`.d.ts.map`/`.js.map` emission for the CLI-only package (166 → 43 entries; 118.7 KiB → 52.9 KiB packed) and switched `smoke-install.mjs` to invoke `npm` via `process.env.npm_execpath` without `shell: true`.

## 5. Known Test & Platform Limitations

- **Unprivileged Windows file symlinks:** NTFS file symlink tests skip cleanly when the OS returns `EPERM`/`EACCES` without Developer Mode or elevation; directory junctions are exercised natively.
- **Cross-device / restricted hard links:** Hard-link tests skip only on `EXDEV`/`EPERM`/`EACCES`.
- **GitHub-hosted CI not yet executed:** `.github/workflows/ci.yml` is authored locally and has **not** run on GitHub-hosted Ubuntu/macOS/Windows runners because nothing has been pushed.
