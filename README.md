# phomber-mcp

A local-first, read-only Model Context Protocol (MCP) server for reviewing saved PH0MBER Gen2 investigations, evidence, citations, and report revisions through MCP-compatible AI agents.

![TypeScript](https://img.shields.io/badge/TypeScript-5.9-blue)
![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.12.0-green)
![MCP](https://img.shields.io/badge/MCP-STDIO%20v2-informational)
![License: MIT](https://img.shields.io/badge/License-MIT-yellow)

> **Independent integration:** `phomber-mcp` is an unofficial, standalone tool built for reviewing local workspaces created by [PH0MBER](https://github.com/s41r4j/phomber) (`v0.0.2`, MIT). It is not affiliated with, endorsed by, or maintained by the upstream PH0MBER project.

## Why phomber-mcp

- **Bring your preferred AI agent** to existing saved investigations over standard MCP STDIO.
- **Inspect evidence and trace citations** without dumping entire raw JSON files into the context window.
- **Compare historical revisions** safely with canonical SHA-256 integrity checks.
- **Keep boundaries explicit** with read-only filesystem containment, server-side `strict` / `standard` privacy modes, and clear epistemic labels.

## Demonstration

Try all seven tools with synthetic data in a fresh source checkout. The demo requires a new `.demo` directory and uses no real PH0MBER workspace or paid API keys.

```sh
npm ci
npm run build
npm run demo:setup
npm run demo:verify
```

The synthetic **Project Helios** demo creates three fictional investigations (`Avery Mercer`, `Northwind Robotics Lab`, and `Jordan Chen`) with conflicting roles, a rejected namesake, a stale review, quarantined Crossref attribution, two valid historical revisions, one intentionally corrupted revision, and unmistakable dummy secrets. See [docs/DEMO.md](docs/DEMO.md) for guided prompts (Tests A–H) and run `npm run demo:clean` when finished.

## Key Features

- **Strictly read-only:** Opens workspace files with `O_RDONLY` (+ POSIX `O_NOFOLLOW`/`O_NONBLOCK`), enforces `nlink === 1n`, rejects symlinks/junctions, and never writes, locks, or initializes databases.
- **Validated data model:** Iterative JSON complexity bounds, canonical SHA-256 verification, modular Zod v4 schemas (`schema_version: "1.0"`), and deep-frozen domain outputs.
- **Server-side privacy modes:** Immutable `strict` and `standard` modes (no unredacted/`off` mode), session-scoped opaque `rpt_<16hex>` report references in `strict` mode, pre-index search sanitization, and URL scrubbing (`http:`/`https:` only).
- **Resource & protocol safety:** Bounded concurrency, sliding per-minute rate limits, timely `REQUEST_TIMEOUT` delivery (retaining leases until underlying work settles), full-envelope UTF-8 byte budgeting, and `stderr`-only sanitized logging.
- **Zero telemetry, zero live recon:** No outbound network requests, no shell execution, no paid AI API dependency.

## Quick Start

**Prerequisites**

- **Production runtime:** Node.js `>=22.12.0`
- **Development tooling (building & testing):** Node.js `>=22.18.0` on the Node 22 line, or Node.js `>=24.0.0` (see [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md))

### Run from npm (Recommended)

```sh
# Run directly with pinned version (STDIO mode; waits for JSON-RPC on stdin)
npx -y phomber-mcp@0.1.0

# Or install globally
npm install -g phomber-mcp@0.1.0
phomber-mcp
```

### Run from Source & Synthetic Demo

```sh
# 1. Clone, install dependencies & build production ESM output
git clone https://github.com/DkHrR/phomber-mcp.git
cd phomber-mcp
npm ci
npm run build

# 2. Use a fresh checkout with no existing .demo directory
npm run demo:setup
npm run demo:verify

# 3. Start the ISOLATED synthetic demo server (forces PHOMBER_HOME=.demo/workspace + strict mode)
node scripts/demo-workspace.mjs start

# 4. Stop the server and check .demo contains only disposable demo files before cleanup
npm run demo:clean
```

> **Do not confuse server modes:**
>
> - `node scripts/demo-workspace.mjs start` — launches the MCP server strictly against `.demo/workspace` in **`strict`** privacy mode (never opens `~/.phomber`).
> - `npm start` / `phomber-mcp` — launches the production STDIO server against your configured `PHOMBER_HOME` (defaults to `~/.phomber` / `%USERPROFILE%\.phomber` if unset).
> - `npm run dev` — runs directly from TypeScript via `tsx` for local development only.

## Agent Configuration

### Antigravity App (Live Verified — Strict Mode)

For Antigravity App, place the configuration at **`.agents/mcp_config.json` in the opened project root** (not only inside a nested `.demo/` folder, or the parent workspace will not register it). Confirm **Workspace Trust**, then restart or start a fresh conversation.

Using the published npm package (pinned to `0.1.0`):

```json
{
  "mcpServers": {
    "phomber-mcp": {
      "command": "npx",
      "args": ["-y", "phomber-mcp@0.1.0"],
      "env": {
        "PHOMBER_HOME": "<ABSOLUTE_PATH_TO_WORKSPACE>",
        "PHOMBER_MCP_PRIVACY_MODE": "strict"
      },
      "tools": {
        "server_info": {
          "eager": true
        }
      }
    }
  }
}
```

Or using a local source build (`"command": "<ABSOLUTE_PATH_TO_NODE>"`, `"args": ["<ABSOLUTE_PATH_TO_REPO>/dist/index.js"]`). Windows paths with spaces are supported directly inside JSON strings (e.g., `"C:\\Program Files\\nodejs\\node.exe"`). Optional `"tools": { "server_info": { "eager": true } }` eager-loads `server_info`; remove that block if a host parser rejects it.

### Other MCP Hosts (Examples Prepared — Pending Live Verification)

Claude Desktop (`claude_desktop_config.json`), Cursor (`.cursor/mcp.json`), VS Code (`.vscode/mcp.json`), and Codex (`config.toml`) examples are documented in [docs/AGENT_INTEGRATION.md](docs/AGENT_INTEGRATION.md).

## Available Tools

All 7 production tools are read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`).

| Tool                      | Purpose                             | Required Args     | Key Optional Args                                                                                  | Returns / Key Limitations                                                                                                          |
| ------------------------- | ----------------------------------- | ----------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `server_info`             | Confirm connectivity and metadata   | None              | None                                                                                               | Name, version, `transport: "stdio"`, `readOnly: true`, `status: "ready"`                                                           |
| `list_reports`            | Discover saved investigations       | None              | `status`, `depth`, `subject_type`, `sort_by`, `limit`, `cursor`                                    | Minimal summaries, counts, `skipped_corrupt_reports`; bounded by `max_reports_inspected`                                           |
| `get_report`              | Bounded summary of one report       | `report_id`       | `revision_hash`, `sections`, `findings_limit`, `sources_limit`                                     | Metadata, findings, sources, `available_revisions.hashes` (hashes verified on load, not on list)                                   |
| `get_evidence`            | Inspect evidence excerpts & reviews | `report_id`       | `finding_id`, `source_id`, `evidence_id`, `review_status`, `stale_reviews_only`, `limit`, `cursor` | Joined excerpts, trust/stale/rejected status; no raw snapshot bodies                                                               |
| `get_citations`           | Trace claims to evidence & sources  | `report_id`       | `origin`, `finding_id`, `evidence_id`, `source_id`, `include_quarantined`, `limit`, `cursor`       | Deduplicated refs, `exact_quote`/`recorded_reference`/`unsupported_or_unavailable`; Crossref quarantined unless matched & accepted |
| `search_reports`          | Literal NFKC keyword search         | `query`           | `match_mode`, `scopes`, `exclude_rejected`, `max_reports_inspected`, `limit`, `cursor`             | Ranked hits & snippets (`[]` in `strict` mode); no regex/SQLite/cache                                                              |
| `compare_report_versions` | Diff two versions of one report     | `before`, `after` | `dimensions`, `include_values`, `limit`, `cursor`                                                  | Value vs. metadata vs. evidence-link diffs; same `report_id` only, SHA-256 verified                                                |

Use MCP `tools/list` for the schemas exposed by the running server. See the [tool guide](docs/MCP_TOOLS.md) and [synthetic examples](docs/EXAMPLES.md).

## Example Workflows

Ask a connected agent:

- _"List my saved reports and summarize their status."_
- _"Show the evidence supporting a particular finding."_
- _"Identify claims with conflicting evidence."_
- _"Which findings have stale or rejected reviews?"_
- _"Trace a recorded claim to its citations."_
- _"Compare this report with its previous verified revision."_
- _"Summarize the report under strict privacy restrictions."_

In the live **Project Helios** strict-mode acceptance run, the agent discovered **3** synthetic reports, matched **2** reports via `search_reports`, inspected **5** evidence records, flagged quarantined Crossref attribution and a stale review, compared **2** valid revisions, received `INTEGRITY_MISMATCH` on the corrupted revision, and withheld sensitive narrative text.

## Architecture

```mermaid
flowchart TD
    Client["MCP-Compatible AI Client"] <-->|"JSON-RPC over STDIO (stdout pure)"| Transport["STDIO Transport (src/index.ts)"]
    Transport --> Server["MCP Server & ToolRegistry (src/server.ts)"]
    Server --> Guard["ResourceGuard & Race Timeout (src/server/)"]
    Guard --> Tools["7 Read-Only Tool Handlers (src/tools/)"]
    Tools --> Services["Domain Services (src/domain/)"]
    Services --> Policy["PrivacyPolicy (standard | strict)"]
    Services --> Adapter["PhomberDataAdapter (Zod v4 + SHA-256)"]
    Adapter --> Complexity["JSON Complexity Guard (src/security/)"]
    Adapter --> Reader["Read-Only Workspace Reader (src/workspace/)"]
    Reader -->|"O_RDONLY + Containment Checks"| Disk[("Local PH0MBER Workspace")]
    Tools --> Response["ResponsePolicy + UTF-8 Byte Budget"]
    Response --> Transport
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/DATA_MODEL.md](docs/DATA_MODEL.md), and [docs/MCP_INTEGRATION.md](docs/MCP_INTEGRATION.md).

## Privacy and Security

- **Local-first & read-only:** Never writes to the workspace, never reads `credentials.json`, `.env`, `history.json`, `cache/`, `logs/`, `exports/`, `search.sqlite`, or deleted-report bodies, and emits zero telemetry.
- **Privacy modes:** `standard` (default) masks secrets, emails (plain & encoded), phones/`tel:`, local paths, and unsafe URLs while keeping useful bounded summaries. `strict` additionally replaces `report_id` with session-scoped HMAC `rpt_<16hex>` tokens, omits free-text summaries/excerpts/snippets/query echoes, and reduces URLs to origin only.
- **Untrusted content boundaries:** Stored text is tagged with `trust_boundary` and static `untrusted_content_notice` with ANSI/control/invisible/bidi characters stripped.
- **Important warning:** Running `phomber-mcp` locally does **not** guarantee that a connected external AI host keeps returned data local.

See [docs/PRIVACY.md](docs/PRIVACY.md), [docs/SECURITY.md](docs/SECURITY.md), and root [SECURITY.md](SECURITY.md).

## Compatibility

| Target                                                                | Status                        | Details                                                               |
| --------------------------------------------------------------------- | ----------------------------- | --------------------------------------------------------------------- |
| **Antigravity App `2.43.0` + Gemini Helium**                          | **Live verified (`strict`)**  | User-observed live run invoked all 7 tools against the synthetic demo |
| **MCP SDK v2 Client (`@modelcontextprotocol/client@2.6.0`)**          | **Programmatically verified** | `standard` + `strict` over STDIO and `InMemoryTransport`              |
| **Raw JSON-RPC STDIO (`--omit=dev` tarball)**                         | **Programmatically verified** | `npm run test:smoke` (`standard` + `strict`)                          |
| **Claude Desktop / Cursor / VS Code / Codex / `agy` / MCP Inspector** | **Prepared — pending**        | Config examples ready; live execution not yet performed               |
| **Windows 10 (x64) / Node `v24.14.1`**                                | **Locally verified**          | Full test, coverage, smoke, and benchmark suites                      |
| **Ubuntu / macOS / Windows (`Node 22`, `24`, `22.12.0` prod)**        | **CI verified**               | All 7 GitHub Actions jobs passed (`ubuntu`, `macos`, `windows`)       |

Detailed benchmarks (10 / 100 / 1,000 synthetic reports; Windows 10, i3-7100U, 3.9 GiB RAM; bounded defaults `list_reports=200`, `search_reports=50`) are recorded in [docs/BENCHMARKS.md](docs/BENCHMARKS.md).

## Configuration Reference

All settings are server-side only and cannot be overridden by MCP tool arguments:

| Environment Variable                  | Default                                 | Allowed Values / Range                            |
| ------------------------------------- | --------------------------------------- | ------------------------------------------------- |
| `PHOMBER_HOME`                        | `~/.phomber` (`%USERPROFILE%\.phomber`) | Valid local directory path                        |
| `PHOMBER_MCP_PRIVACY_MODE`            | `standard`                              | `standard`, `strict` (no `off` mode)              |
| `PHOMBER_MCP_MAX_FILE_BYTES`          | `16 MiB` (inv/rev), `4 MiB` (snap)      | `1,024`–`33,554,432` (snaps capped at `16 MiB`)   |
| `PHOMBER_MCP_MAX_RESPONSE_BYTES`      | `65,536` (64 KiB)                       | `1,024`–`524,288` (512 KiB)                       |
| `PHOMBER_MCP_MAX_CONCURRENT_REQUESTS` | `4`                                     | `1`–`32`                                          |
| `PHOMBER_MCP_MAX_REQUESTS_PER_MINUTE` | `120`                                   | `1`–`600`                                         |
| `PHOMBER_MCP_REQUEST_TIMEOUT_MS`      | `15,000`                                | `100`–`60,000`                                    |
| `PHOMBER_MCP_LOG_LEVEL`               | `error`                                 | `silent`, `error`, `warn`, `info` (`stderr` only) |

## Development

```sh
npm run dev          # Run from TypeScript via tsx (development only)
npm run typecheck    # Strict TypeScript check
npm run lint         # ESLint flat config + typescript-eslint
npm run format:check # Prettier verification
npm run build        # Clean & compile production ESM output to dist/
```

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

## Testing

```sh
npm test             # Run all 25 Vitest suites
npm run test:unit    # Unit tests only
npm run test:integration # Integration & STDIO tests
npm run test:coverage # Enforce V8 coverage thresholds
npm run test:smoke   # Pack & test --omit=dev tarball over STDIO
npm run benchmark    # Synthetic 10 / 100 / 1,000-report benchmark
npm run check:release # Full pre-release verification gate
```

See [docs/TESTING.md](docs/TESTING.md) and [docs/README.md](docs/README.md).

## Limitations

- **Strict search** can match text hidden from responses. Report IDs, ranks and matched scopes can reveal whether a term occurs. Connect only to a workspace the agent is allowed to search.
- **Heuristic redaction** cannot guarantee 100% removal of arbitrary PII inside unstructured prose.
- **Content framing** cannot guarantee immunity against indirect prompt injection.
- **Portable Node.js FS checks** cannot eliminate every concurrent local TOCTOU race (no portable `openat(2)`; Windows lacks `O_NOFOLLOW`).
- **Bounded scans:** `list_reports` (default `200`, max `500`) and `search_reports` (default `50`, max `200`) report incomplete scans explicitly via `scan_incomplete` / `partial_results`.
- **Schema & epistemic limits:** Supports PH0MBER Gen2 `schema_version: "1.0"` only. Structural citations do not prove factual truth; SHA-256 hashes verify retention consistency, not authenticity or identity ownership.
- **Live host coverage:** Live verification currently covers **Antigravity App `2.43.0` (`strict` mode)** only; live `standard` mode and other hosts remain pending.

## Roadmap

10-phase development plan ([docs/ROADMAP.md](docs/ROADMAP.md)): `v0.1.0` prepared with all 7 GitHub Actions CI jobs passing.

## Contributing

Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md). Always use synthetic data in issues, tests, and pull requests.

## Acknowledgments

`s41r4j` created [PH0MBER](https://github.com/s41r4j/phomber). This independent integration targets its MIT-licensed Gen2 release and includes no legacy Python code.

## License

[MIT](LICENSE) — Copyright (c) 2026 phomber-mcp contributors. Upstream PH0MBER Gen2 attribution and verbatim MIT notice are preserved in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
