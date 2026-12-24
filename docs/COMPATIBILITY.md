# Compatibility Matrix: `phomber-mcp`

## 1. Node.js Version Requirements (Verified from `package-lock.json`)

| Context | Minimum Node.js | Driving Dependency |
| --- | --- | --- |
| **Production runtime** (`phomber-mcp` tarball) | **`>=22.12.0`** declared floor (`>=20` actual prod deps) | `@modelcontextprotocol/server@2.6.0` (`>=20`), `zod@4.6.7` (no upper/lower engine cap) |
| **Development & tests** (`npm ci` + `npm run check`) | **`>=22.18.0`** on Node 22, or **`>=24.0.0`** | `vitest@5.1.2` (`^22.12.0 \|\| ^24.0.0 \|\| >=26.0.0`), `eslint@10.17.0` (`^20.19.0 \|\| ^22.13.0 \|\| >=24`), transitive dev deps `hashery@3.0.6` & `hookified@3.3.1` (`>=22.18`) |
| **CI matrix** (`.github/workflows/ci.yml`) | Node `22` & Node `24` (+ separate prod-only `22.12.0` smoke job) | Official latest patches per LTS/current line |

`package.json` intentionally retains `"engines": { "node": ">=22.12.0" }` for the production runtime because no runtime dependency requires Node `>=22.13.0` or `>=22.18.0`.

## 2. Operating System Verification Status

| OS | Node.js | Status | Notes |
| --- | --- | --- | --- |
| **Windows 10 (`win32`, x64)** | `v24.14.1` | **Verified locally** | Full suite (unit, integration, privacy, junction, hard-link, spaces/Unicode, read-only file, tarball smoke, benchmarks) |
| **Windows (`windows-latest`)** | `22`, `24` | **Verified in GitHub Actions CI** | Passed all steps on `main` (`npm ci`, `typecheck`, `lint`, `format:check`, `build`, `test:coverage`, `test:smoke`, `npm pack --dry-run`) |
| **Linux (`ubuntu-latest`)** | `22`, `24` (+ `22.12.0` prod) | **Verified in GitHub Actions CI** | Passed matrix jobs plus `Production minimum runtime (Node 22.12.0)` prod-only tarball smoke job |
| **macOS (`macos-latest`)** | `22`, `24` | **Verified in GitHub Actions CI** | Passed all steps on `main` |

## 3. Upstream PH0MBER Compatibility

- Pinned upstream commit inspected: `94ffbeb72d2efaefc476fe7f13d167f981d26a1b` (`v0.0.2`, MIT).
- Supported report schema version: `"1.0"`. Unsupported versions fail closed with `UNSUPPORTED_SCHEMA_VERSION`.
- Crossref publication findings are conservatively quarantined (`unverified-publication-attribution`) unless reviewed as `identity: "matched"` and `review: "accepted"`.
- Deferred upstream files not read: `profiles.json`, `collections.json`, `library.json`, `.write-lock`, raw snapshot payloads, `search.sqlite`.

## 4. MCP SDK & Host Compatibility

- Server SDK: `@modelcontextprotocol/server@2.6.0` (modular v2, STDIO transport).
- Test Client SDK: `@modelcontextprotocol/client@2.6.0` (devDependency only).
- Verified empirically in Phase 7: malformed `enum` and wrong-type arguments return SDK `{ isError: true }` without echoing submitted sensitive values.
- **Live host verified:** **Antigravity App `2.43.0` with Gemini Helium** (`strict` privacy mode, all 7 tools verified by user against the synthetic Project Helios demo on Windows 10 x64).
- **Other hosts / modes:** Live `standard`-mode workflows, Claude Desktop, Cursor, VS Code, Codex, `agy` CLI, and MCP Inspector have **not** been live-verified yet. See [HOST_COMPATIBILITY.md](HOST_COMPATIBILITY.md).
