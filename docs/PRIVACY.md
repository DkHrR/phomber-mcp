# Privacy Model & Data Minimization: `phomber-mcp`

> **Phase 8 Verification Note:** Demo workspace verification (`npm run demo:verify`) and session-restart STDIO integration tests confirm strict-mode `rpt_<16hex>` tokens invalidate cleanly across restarts (`REPORT_NOT_FOUND`), zero dummy sentinels leak in either mode, and Antigravity configs default to `strict`. See [AGENT_INTEGRATION.md](AGENT_INTEGRATION.md) for external AI host privacy warnings.

---

## 1. Privacy Modes (`PHOMBER_MCP_PRIVACY_MODE`)

Only two modes exist: **`standard` (default)** and **`strict`**. There is intentionally **no `off` or unredacted mode**, and MCP tool arguments can **never** weaken the configured server policy.

| Control | `standard` (default) | `strict` |
| --- | --- | --- |
| Credentials, API keys, JWTs, private keys, auth/cookie headers, `session_id=` | Masked | Omitted or masked |
| Emails (plain, `%40`, `&#64;`, `&#x40;`, `&commat;`) & phones / `tel:` URIs | Masked | Omitted or masked |
| Absolute local filesystem paths (Windows drive/UNC, POSIX local roots) | Masked | Omitted or masked |
| Base64 `data:` URLs & `portrait.data_url` | Omitted / masked | Omitted / masked |
| ANSI, C0/C1 control, zero-width, and bidi-override characters | Stripped | Stripped |
| Report identifiers (`report_id`) | Persisted ID | Session-scoped opaque HMAC token (`rpt_<16hex>`) |
| Report display `name` | Sanitized label (max 120 chars) | Placeholder `Subject [<8hex>]` |
| `subject_type` (`list_reports` / `get_report`) | Sanitized string | Normalized enum (`person` \| `organization` \| `other` \| `null`) |
| `overview.summary`, `warnings`, `plan`, `article_outline.limitations` | Sanitized & bounded | Omitted (`[omitted in strict mode]` / `[]`) |
| `article_outline.sections[].title` | Sanitized & bounded | Generic `Section <N>` |
| `finding.value` & diff `before_summary` / `after_summary` | Sanitized & bounded (independently) | Omitted (`[redacted in strict mode]` / absent) |
| `evidence.excerpt` & `citation.claim_preview` | Sanitized & bounded | Restricted (`[restricted in strict mode]`) |
| `search_reports` `query_terms` echo & `snippets` | Sanitized terms; bounded snippets | `query_terms: []`; `snippets: []` |
| Source URLs (`http:`/`https:` only; zero network/DNS) | Userinfo stripped; sensitive query/fragment/path scrubbed | Origin only (`https://host[:port]`); `sensitive_url_omitted: true` when path/query/hash existed |
| `redacted_count` | Counts redactions in emitted fields | Counts only transformations on emitted fields (does not leak presence of secrets in omitted values) |
| Pagination cursors | HMAC-SHA256 bound to session + tool + filters + `privacy_mode` | HMAC-SHA256 bound to session + tool + filters + `privacy_mode` |

---

## 2. Configuration

Configure privacy and resource boundaries exclusively through trusted server-side environment variables or `ServerConfigInput`:

- `PHOMBER_MCP_PRIVACY_MODE`: `"standard"` (default) or `"strict"` (case-insensitive; any other value such as `"off"` or `"unredacted"` fails with `INVALID_CONFIGURATION`).
- `PHOMBER_MCP_MAX_RESPONSE_BYTES`: `1024`–`524288` (default `65536`).
- `PHOMBER_MCP_MAX_CONCURRENT_REQUESTS`: `1`–`32` (default `4`).
- `PHOMBER_MCP_MAX_REQUESTS_PER_MINUTE`: `1`–`600` (default `120`).
- `PHOMBER_MCP_REQUEST_TIMEOUT_MS`: `100`–`60000` (default `15000`).
- `PHOMBER_MCP_LOG_LEVEL`: `"silent" | "error" | "warn" | "info"` (default `"error"`).

MCP tool arguments cannot override `PHOMBER_HOME`, `privacyMode`, or any limit above.

---

## 3. Data Flow & Trust Boundaries

```text
Workspace reader (allowlist, O_RDONLY, nlink===1n, symlink/junction checks)
  -> Validated adapter (complexity caps, canonical SHA-256 check, Zod v4, deep-freeze)
  -> Domain services (strict/standard minimization, pre-index search sanitization, Crossref quarantine)
  -> Tool handlers (allowlisted projections only)
  -> ResponsePolicy (iterative non-mutating defense-in-depth sanitizeText)
  -> Output Zod v4 validation + full-envelope UTF-8 byte budgeting
  -> MCP STDIO stdout (pure JSON-RPC) | stderr (static codes only, zero args/queries/paths)
```

Every text-bearing payload is tagged with a `trust_boundary` (`server_metadata`, `untrusted_external_data`, `untrusted_ai_synthesis`, `investigator_input`, or `unverified_claim`) alongside static `untrusted_content_notice` and epistemic disclaimers.

---

## 4. Explicit Limitations

1. **External AI hosts are outside server control:** Running `phomber-mcp` locally does **not** guarantee that a connected AI host or cloud model keeps returned data local, does not retain prompts/responses, or complies with your organization's data-handling policies. Review your MCP host's privacy and retention settings before using `phomber-mcp` on sensitive workspaces.
2. **Regex masking is defense-in-depth, not perfection:** Heuristic pattern matching (`src/security/output-privacy.ts`) cannot guarantee 100% removal of arbitrary personal details, non-standard credentials, obfuscated identifiers, or names inside unstructured prose. Use `strict` mode when minimizing exposure matters.
3. **Content framing cannot guarantee prompt-injection immunity:** Labeling stored text as `untrusted_external_data` and stripping control/invisible/bidi characters reduces spoofing risk, but downstream language models may still misinterpret hostile stored text. Keep connected agents least-privileged.
4. **Strict search can confirm a term.** The server sanitizes text before matching and withholds snippets and query echoes in strict mode. It still searches subject names, finding values, evidence excerpts and article text in enabled scopes. A hit, its rank and its scopes can reveal a match. Counts of excluded items can also reveal that a term occurs. Connect an agent only to reports it has permission to search. Use synthetic data for demos.
5. **Session-scoped opaque IDs:** `rpt_<16hex>` tokens are derived from an ephemeral per-session HMAC key and a bounded 10,000-entry map. Restarting the server invalidates prior opaque tokens and cursors.
6. **Conservative Crossref quarantine:** Unresolved Crossref publication findings return `eligible_for_article: false` (`unverified-publication-attribution`) unless reviewed as `identity: "matched"` and `review: "accepted"`. Even accepted records do not constitute legal or factual proof.

---

## 5. Local Storage Boundaries & Responsible Use

- **Zero writes & zero network:** `phomber-mcp` never writes to the workspace, never creates caches or SQLite indexes, never runs live reconnaissance, never fetches source URLs, and emits zero telemetry.
- **Excluded workspace files:** `credentials.json`, `.env`, `history.json`, `config.json`, `cache/`, `logs/`, `exports/`, `search.sqlite`, `deleted/` report bodies, `.write-lock`, and raw HTML files are never read.
- **Responsible use:** Use `phomber-mcp` solely to review lawfully collected, authorized local investigations. Do not point development or automated tests at real investigation workspaces.

---

## 6. Synthetic Comparison Example

Given a fictional report containing an email, API key, and private source path:

- **`standard` mode (`list_reports`):**
  ```json
  {
    "privacy_mode": "standard",
    "report_id": "avery-privacy-case-00000000-0000-4000-8000-000000000042",
    "name": "Avery Northwind [email redacted]",
    "subject_type": "person-private-note"
  }
  ```
- **`strict` mode (`list_reports`):**
  ```json
  {
    "privacy_mode": "strict",
    "report_id": "rpt_8f3a1c2d4e5b6a70",
    "name": "Subject [4e5b6a70]",
    "subject_type": "other"
  }
  ```
The same `rpt_8f3a1c2d4e5b6a70` token is accepted by `get_report`, `get_evidence`, `get_citations`, and `compare_report_versions` for the lifetime of that server session.
