# Releasing `phomber-mcp`

> **Status:** `phomber-mcp` `0.1.0` is currently an **unreleased** release candidate with `"private": true` in `package.json`. Do **not** run publication commands without explicit maintainer authorization.

## 1. Pre-Release Checklist

- [ ] Confirm clean working tree on `main` (no `.demo/`, `.agents/mcp_config.json`, `.env`, `.npmrc`, `*.tgz`, `*.zip`, or personal reports tracked).
- [ ] Re-verify npm package name availability (`npm view phomber-mcp` returning HTTP `404` / `E404`; never assume network errors mean availability).
- [ ] Verify GitHub Actions CI passes on `ubuntu-latest`, `windows-latest`, and `macos-latest` for Node `22` and `24`, plus the `min-prod-runtime` Node `22.12.0` job.
- [ ] Verify `npm audit` and `npm audit --omit=dev` report zero unmitigated vulnerabilities.
- [ ] Confirm `LICENSE`, `THIRD_PARTY_NOTICES.md`, `README.md`, `SECURITY.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, and `docs/` are accurate and contain no fabricated URLs or contact details.
- [ ] Confirm `CHANGELOG.md` has the release date populated for `0.1.0`.

## 2. GitHub Repository Creation & Metadata

1. Create a public repository on GitHub (e.g., `<owner>/phomber-mcp`) **without** initializing a duplicate `README` or `LICENSE`.
2. Add the verified remote and push `main` once authorized:
   ```sh
   git remote add origin https://github.com/<owner>/phomber-mcp.git
   git push -u origin main
   ```
3. Populate verified metadata in `package.json`:
   - `repository`: `{ "type": "git", "url": "git+https://github.com/<owner>/phomber-mcp.git" }`
   - `homepage`: `"https://github.com/<owner>/phomber-mcp#readme"`
   - `bugs`: `{ "url": "https://github.com/<owner>/phomber-mcp/issues" }`
   - `author`: verified maintainer name (and optional email/URL)
4. Enable **Private vulnerability reporting** in GitHub Security settings (referenced by [SECURITY.md](../SECURITY.md)).
5. Add repository description and topics, then verify CI runs green on GitHub.

## 3. npm Authentication Prerequisites

Before publishing to the public npm registry:

- Ensure you have a verified npm account with **2FA enabled** (`auth-and-writes` or passkey/TOTP).
- Prefer **npm Trusted Publishing (OIDC)** via GitHub Actions when configured, or a short-lived granular access token scoped strictly to `phomber-mcp`.
- Never commit `.npmrc` tokens or paste credentials into logs or issues.
- Confirm your active account via `npm whoami`.

## 4. Authorized Publication Sequence

> **Important:** `"private": true` intentionally blocks accidental `npm publish`. Remove it **only** immediately before an authorized publication (and commit that exact release commit).

1. Update `package.json`:
   - Populate verified `repository`, `homepage`, `bugs`, and `author`.
   - Date the changelog. Update installation instructions, release notes and RC-only notices before building.
   - Remove `"private": true` for an authorized release, including a scoped release. Set public access separately when publishing.
   - Verify `"version"` matches the intended SemVer release (e.g., `0.1.0`).
2. Run the full release gate cleanly:
   ```sh
   npm ci
   npm run check:release
   npm audit --omit=dev
   ```
3. Inspect the exact tarball contents and checksum:
   ```sh
   npm pack --dry-run
   npm pack
   node scripts/smoke-install.mjs --tarball ./phomber-mcp-0.1.0.tgz
   ```
   Confirm only `dist/**/*.js`, `package.json`, `LICENSE`, `THIRD_PARTY_NOTICES.md`, `README.md`, `SECURITY.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, and `docs/*.md` are included. Confirm zero `.d.ts`, `.map`, `.demo`, `.agents`, `tests`, `scripts`, or secret files.
4. Commit the final release files. Confirm hosted CI has passed on that commit before tagging it. Any later edits require a new build and a fresh tarball check.
   ```sh
   git add package.json package-lock.json README.md CHANGELOG.md docs/RELEASING.md
   git diff --cached --stat
   git commit -m "chore(release): prepare v0.1.0"
   git push origin main
   # Wait for the release commit to pass hosted CI before tagging that commit.
   git tag -a v0.1.0 -m "phomber-mcp v0.1.0"
   ```
5. Publish the same tested archive only after release approval. These examples assume the unscoped package name and version shown above.
   ```sh
   npm publish ./phomber-mcp-0.1.0.tgz --access public
   ```
   If publishing from GitHub Actions with OIDC Trusted Publishing or `--provenance`, verify npm's current provenance requirements in the [official npm provenance docs](https://docs.npmjs.com/generating-provenance-statements).
6. Push the release tag after publication.
   ```sh
   git push origin v0.1.0
   ```
7. Create the GitHub Release for `v0.1.0` using the finalized release notes and attach checksums if desired.

## 5. Post-Publication Verification

Verify the **published** registry artifact from an isolated temporary directory (outside the checkout):

```sh
npm view phomber-mcp version dist-tags license bin
mkdir /tmp/phomber-mcp-verify && cd /tmp/phomber-mcp-verify
npm init -y
npm install --omit=dev phomber-mcp@0.1.0
npx --no-install phomber-mcp < /dev/null
```

Confirm:
- Installed version is `0.1.0` with only `@modelcontextprotocol/server` and `zod` in production dependencies.
- `README.md` relative links render properly on the npm package page and resolve inside `node_modules/phomber-mcp/`.
- `THIRD_PARTY_NOTICES.md` and `LICENSE` are present.
- STDIO initialization discovers exactly 7 tools and shuts down cleanly.

## 6. Recovery for a Defective Release

- **Never rely on `npm unpublish`** for production recovery — npm restricts unpublishing after 72 hours or when packages have dependents, and re-publishing the same version string is blocked.
- Immediately **deprecate** the defective version with a clear reason:
  ```sh
  npm deprecate phomber-mcp@0.1.0 "Critical defect fixed in 0.1.1; please upgrade."
  ```
- Fix the defect on `main` with a regression test, bump to a patch release (`npm version patch`, e.g., `0.1.1`), re-run `npm run check:release`, and publish `0.1.1`.
- For security vulnerabilities, publish a GitHub Security Advisory referencing the affected and patched versions.

## 7. Draft Release Notes — `v0.1.0` (UNRELEASED DRAFT)

> **UNRELEASED DRAFT** — Not yet published. Verify checksums, repository URLs, and CI status before attaching to a public GitHub Release.

### Highlights

- **Independent, local-first, read-only MCP server** for reviewing saved [PH0MBER Gen2](https://github.com/s41r4j/phomber) (`v0.0.2`, `schema_version: "1.0"`) investigations over STDIO using the official MCP TypeScript SDK v2 and Zod v4.
- **Seven read-only MCP tools:** `server_info`, `list_reports`, `get_report`, `get_evidence`, `get_citations`, `search_reports`, and `compare_report_versions`.
- **Evidence & citation inspection:** Linked excerpts, trust/review status, stale-review flags, deterministic citation references, `exact_quote` vs. `recorded_reference` vs. `unsupported_or_unavailable` labels, and conservative quarantine for unverified Crossref publication attribution.
- **Historical revision comparison:** Same-report diffing with iterative canonical JSON SHA-256 verification (`INTEGRITY_MISMATCH` on corrupted revisions).
- **Privacy & security hardening:** Immutable server-side `standard` and `strict` privacy modes (no unredacted mode), session-scoped opaque `rpt_<16hex>` references in `strict` mode, pre-index search sanitization, URL scrubbing, bounded concurrency/rate/timeout controls with timely `REQUEST_TIMEOUT` delivery, full-envelope UTF-8 byte budgeting, and read-only handle-based filesystem containment.
- **Reproducible synthetic demo:** `demo:setup`, `demo:verify`, `demo:start` (forced synthetic `PHOMBER_HOME` + `strict` mode), and `demo:clean` using the fictional **Project Helios** workspace.
- **Live agent verification:** Verified in a user-observed live acceptance run on **Antigravity App `2.43.0` with Gemini Helium** (`strict` mode, all 7 tools invoked against synthetic data).

### Known Limitations

- Supports PH0MBER Gen2 `schema_version: "1.0"` workspaces only; never triggers live reconnaissance or writes to disk.
- Live host verification currently covers **Antigravity App `2.43.0` (`strict` mode)** only. Live `standard` mode, Claude Desktop, Cursor, VS Code, Codex, `agy`, and MCP Inspector remain pending.
- Heuristic redaction cannot guarantee 100% PII removal in free text, and content framing cannot guarantee immunity from indirect prompt injection.
- Portable Node.js filesystem APIs cannot eliminate every concurrent local TOCTOU race (no portable `openat(2)`; Windows lacks `O_NOFOLLOW`).
- Local development and test verification ran on Windows 10 (x64) / Node `v24.14.1`; hosted CI across Linux, macOS, and Node 22 awaits repository publication.
