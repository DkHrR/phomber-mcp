# Development Guide: `phomber-mcp`

This guide covers local development, building, testing, and troubleshooting for `phomber-mcp`.

> **Current Phase:** Phase 10 local release preparation complete (see [RELEASING.md](RELEASING.md)). Publication to GitHub/npm and upstream outreach await explicit authorization.

## Prerequisites

- **Node.js:** Production runtime floor `>=22.12.0`; development tooling (`eslint@10`, transitive dev deps `hashery`/`hookified`) requires `>=22.18.0` on Node 22 or `>=24.0.0`. See [COMPATIBILITY.md](COMPATIBILITY.md).
- **npm:** Bundled with Node.js (uses `package-lock.json`).
- **OS:** Windows, macOS, or Linux.

PH0MBER itself does **not** need to be installed for Phase 2 development.

## Installation

```sh
npm ci
```

## Development Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Run the STDIO server directly from TypeScript via `tsx` (development only) |
| `npm run build` | Remove `dist/` and compile production ESM output via `tsc -p tsconfig.build.json` |
| `npm start` | Run the compiled server (`node dist/index.js`) |
| `npm run typecheck` | Run strict TypeScript type-checking (`tsc --noEmit`) |
| `npm run lint` | Lint source, tests, and config with ESLint flat config + `typescript-eslint` |
| `npm run lint:fix` | Auto-fix safe ESLint issues |
| `npm run format` | Format repository files with Prettier |
| `npm run format:check` | Check formatting without modifying files |
| `npm test` | Run Vitest unit and integration tests |
| `npm run test:unit` | Run unit tests (`tests/unit`) |
| `npm run test:integration` | Run integration tests (`tests/integration`) |
| `npm run test:watch` | Run Vitest in watch mode |
| `npm run test:coverage` | Run Vitest with V8 coverage reporting & thresholds |
| `npm run test:smoke` | Pack & test production-only tarball over STDIO |
| `npm run benchmark` | Run local synthetic workspace benchmark (10/100/1,000 reports) |
| `npm run demo:setup` | Generate isolated synthetic `.demo/` workspace + Antigravity config (`strict` default) |
| `npm run demo:verify` | Verify `.demo/` workspace, config, and zero sentinel leaks in both privacy modes |
| `npm run demo:start` | Launch the isolated synthetic demo server (`PHOMBER_HOME=.demo/workspace`, `strict` mode) |
| `npm run demo:clean` | Safely remove `.demo/` using marker verification |
| `npm run check` | Run `typecheck`, `lint`, `format:check`, `build`, and `test` in sequence |
| `npm run check:release` | Run `check`, `test:coverage`, `test:smoke`, and `npm pack --dry-run` |

> **Note:** `tests/integration/stdio.test.ts` launches `dist/index.js`. Run `npm run build` before `npm test` (or use `npm run check`, which builds before running tests).

## Architecture Overview (Phase 6)

```text
src/
├── index.ts                  # Executable entrypoint (shebang, serveStdio, signal cleanup)
├── server.ts                 # createServer() / createServerInstance() factory (7 production tools)
├── adapters/
│   ├── index.ts              # Public exports for the validated data adapter
│   └── phomber-adapter.ts    # PhomberDataAdapter (includes listRevisionHashes)
├── config/
│   ├── metadata.ts           # Single source of truth reading name/version from package.json
│   ├── server.ts             # Immutable server config (response budget, log level, workspace, complexity)
│   └── workspace.ts          # Runtime Zod-validated workspace configuration (no FS side effects)
├── domain/
│   ├── citations-service.ts  # Deterministic deduplicated citation & source linkage index
│   ├── diff-service.ts       # Same-report canonical revision comparison service
│   ├── evidence-service.ts   # Joined paginated evidence ledger with review/stale status
│   ├── integrity.ts          # Iterative canonicalJSON, contentHash, findingFingerprint, assertContentHash
│   ├── report-service.ts     # list_reports & get_report bounded allowlisted projections
│   ├── search-service.ts     # Sequential in-memory NFKC literal keyword search
│   ├── trust.ts              # assessFinding(), eligibility checks, subject display label
│   └── schemas/              # Modular Zod v4 upstream v1.0 schemas & validateInvestigationDocument()
├── errors/
│   ├── mcp-error-mapper.ts   # ToolApplicationError & exhaustive sanitized MCP error mapper
│   └── workspace-error.ts    # Structured, path-free WorkspaceError and 19 error codes
├── security/
│   ├── json-complexity.ts    # Iterative depth/node/array/key/string & cycle validator
│   ├── output-privacy.ts     # Text/URL masking, encoded contact/path/header rules, trust notices
│   └── privacy-policy.ts     # Immutable standard|strict policy, opaque rpt_ codec, ResponsePolicy
├── server/
│   ├── compose.ts            # Explicit AppDependencies composition (zero workspace FS at init)
│   ├── register-tool.ts      # ToolRegistry & registerReadOnlyTool() helper (+ ResourceGuard)
│   ├── resource-guard.ts     # Local bounded concurrency, sliding RPM, and request timeout guard
│   └── response.ts           # formatToolSuccess() with UTF-8 byte budget & ResponsePolicy
├── workspace/
│   ├── index.ts              # Public exports for the read-only workspace reader
│   ├── path-containment.ts   # ID/hash validation, segment-aware containment, symlink/junction/nlink guards
│   ├── read-only-fs.ts       # O_RDONLY bounded JSON reader & streaming opendir caps (dirs + files)
│   └── reader.ts             # PhomberWorkspaceReader (includes listRevisionHashes)
├── tools/
│   ├── compare-report-versions.ts
│   ├── get-citations.ts
│   ├── get-evidence.ts
│   ├── get-report.ts
│   ├── list-reports.ts
│   ├── search-reports.ts
│   └── server-info.ts
└── utils/
    ├── logger.ts             # Sanitized single-line stderr-only logger (never writes to stdout)
    └── pagination.ts         # Opaque bound base64url cursor & slice pagination

tests/
├── fixtures/
│   ├── domain-fixtures.ts                # Minimal & full synthetic Investigation v1.0 builders
│   ├── investigation-workspace-fixture.ts # Multi-report Phase 5 fixture with revisions & dummy secrets
│   ├── upstream-reference-vectors.json   # Independent vectors from pinned upstream src/core/trust.ts
│   └── workspace-fixture.ts              # Isolated synthetic temp workspace & SHA-256 manifest builder
├── unit/                                 # Config, logger, errors, pagination, privacy, tools, FS, schemas
└── integration/                          # STDIO 7-tool workflow, in-process server, reader, adapter
```

### Synthetic Fixture Usage

All workspace reader tests use `createSyntheticWorkspace()` in `tests/fixtures/workspace-fixture.ts`, which creates an isolated temporary directory under `os.tmpdir()` populated strictly with fictional data, dummy secrets (`DUMMY_DEEPSEEK_KEY_NEVER_EXPOSE_987654321`), forbidden files (`credentials.json`, `.env`, `search.sqlite`, `history.json`, `config.json`), malformed/empty/bad-UTF-8/oversized reports, a deleted-report marker, and a sibling prefix-collision directory (`ws-evil`). Phase 3B adapter and schema tests additionally use `tests/fixtures/domain-fixtures.ts` and independent reference vectors in `tests/fixtures/upstream-reference-vectors.json`. Every test removes its temporary directory in `afterEach`. Never point tests at a real `~/.phomber` workspace.

### Design Invariants

- **STDOUT purity:** `stdout` carries exclusively MCP JSON-RPC wire messages; diagnostics write strictly to `stderr`.
- **No child processes in production:** Only `tests/integration/stdio.test.ts` spawns the server via `StdioClientTransport`.
- **No network or telemetry:** Zero outbound HTTP calls and zero analytics.
- **No `tsx` in production:** The npm `bin` points directly to compiled `dist/index.js`.

## Example Local Antigravity MCP Configuration

Build the server first (`npm run build`), then add an entry like the following to your local Antigravity MCP configuration (using absolute paths for your machine):

```json
{
  "mcpServers": {
    "phomber-mcp": {
      "command": "node",
      "args": ["/path/to/phomber-mcp/dist/index.js"]
    }
  }
}
```

On Windows, replace the path with your escaped path, for example:

```json
{
  "mcpServers": {
    "phomber-mcp": {
      "command": "node",
      "args": ["C:\\path\\to\\phomber-mcp\\dist\\index.js"]
    }
  }
}
```

> **Note:** This example is provided for reference only; do not assume compatibility with every MCP host until verified directly against that host.

## Troubleshooting Common STDIO Issues

- **Malformed JSON-RPC / parse errors on client:** Confirm nothing writes to `stdout` (no `console.log`, no startup banner). ESLint enforces `"no-console": "error"`.
- **`dist/index.js` not found in tests or client:** Run `npm run build` first so compiled JavaScript exists.
- **Server hangs waiting on stdin:** In STDIO mode, MCP servers wait silently for JSON-RPC messages on `stdin` and exit when `stdin` closes or `SIGINT`/`SIGTERM` is received. That is expected behavior when invoked directly from a terminal.
- **Windows path issues in host config:** Use full absolute paths to `dist/index.js` and ensure Node.js `>=22.12.0` is on `PATH`.
- **Permission errors when invoking `bin` directly on POSIX:** Ensure `dist/index.js` retains executable permissions or invoke via `node dist/index.js`.
