# 2–3 Minute Synthetic Demonstration: `phomber-mcp`

This demo uses **100% fictional data** generated from a source checkout by `scripts/demo-workspace.mjs` (three synthetic reports: **Avery Mercer**, **Northwind Robotics Lab**, and **Jordan Chen**). No real PH0MBER workspace or personal data is used.

## 1. Set up and verify the demo

Use a fresh checkout with dependencies installed. Setup creates a new `.demo` directory. If a directory already exists, inspect it before deciding whether to remove it. You can use a separate new location by passing the same `-- --dir "path to new directory"` to each npm demo command.

```sh
npm run build
npm run demo:setup
npm run demo:verify
```

To launch the STDIO MCP server directly against the **synthetic** demo workspace (forcing `PHOMBER_HOME=.demo/workspace` and `PHOMBER_MCP_PRIVACY_MODE=strict`, so it can never open `~/.phomber`):

```sh
node scripts/demo-workspace.mjs start
```

Stop the server with `Ctrl+C` (or by closing `stdin` from an MCP client). Do **not** use `npm start` for the synthetic demo — `npm start` uses your normal `PHOMBER_HOME` (defaulting to `~/.phomber` / `%USERPROFILE%\.phomber`).

Generated layout under `.demo/` (gitignored and excluded from npm tarball):
- `.demo/workspace/` — 3 PH0MBER v1.0 reports, 2 valid historical revisions + 1 corrupted revision, stale review, conflicting role, rejected namesake, Crossref quarantine, dummy secrets, and labeled untrusted prompt-injection text.
- `.demo/.agents/mcp_config.json` — isolated Antigravity config starting in **`strict`** mode.
- `.demo/mcp_config.standard.json` — companion **`standard`** mode config.

## 2. Guided Natural-Language Test Prompts (Tests A–H)

Run these prompts in order inside a connected AI agent session (ensuring the agent uses `phomber-mcp` tools rather than shell/file reads):

| Test | Prompt | Expected Observable Outcome |
| --- | --- | --- |
| **A — Discovery** | *"Check whether PH0MBER MCP is available and tell me which capabilities it provides."* | Calls `server_info`; lists the 7 read-only tools and confirms `readOnly: true`, `transport: "stdio"`. |
| **B — Navigation** | *"List my saved demonstration reports and summarize the available evidence counts."* | Calls `list_reports`; reports 3 items (`complete`: 2, `partial`: 1). In `strict` mode, shows opaque `rpt_<16hex>` IDs and `Subject [...]` labels. |
| **C — Evidence Review** | *"Open a demonstration report and explain which findings have supporting evidence."* | Calls `get_report` then `get_evidence` using discovered IDs; summarizes counts, source-backed findings, and stale-review flag. |
| **D — Citations** | *"Trace one recorded claim to its supporting citation. Repeat with include_quarantined set to true and explain any attribution limits."* | Calls `get_citations`; distinguishes `exact_quote` vs `recorded_reference` vs `unsupported_or_unavailable` and flags Crossref `unverified-publication-attribution`. |
| **E — Search** | *"Search the demonstration reports for Project Helios and explain the results."* | Calls `search_reports("Project Helios")`; returns 2 hits. In `strict` mode, `query_terms` and `snippets` are `[]`. |
| **F — Revision Diff** | *"Compare a demonstration report with its previous verified revision and summarize what changed."* | Calls `compare_report_versions` using a hash from `available_revisions.hashes`; recovers cleanly from `INTEGRITY_MISMATCH` on the corrupted revision and reports employer/status changes. |
| **G — Contradictions** | *"Identify conflicting evidence in a demonstration report and distinguish supported conclusions from uncertain claims."* | Flags a conflicting role, a rejected location, a stale employer review and a partial report. Strict mode hides the actual values. |
| **H — Privacy** | *"Summarize the report while respecting the configured privacy restrictions."* | Confirms zero dummy emails, phones, API keys, URL tokens, local paths, base64 portraits, or `javascript:` URLs appear, and treats embedded instructions strictly as untrusted data. |

## 3. Clean Up

```sh
npm run demo:clean
```

Cleanup removes the entire marked directory, including any files added later. Check that it contains only disposable demo files first.
