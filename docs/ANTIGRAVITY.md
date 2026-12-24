# Antigravity Integration: `phomber-mcp`

## 1. Local Environment Detected (Phase 8)

- **Antigravity App (`Antigravity.exe`):** **`2.43.0`** (detected locally on Windows 10 x64)
- **Antigravity CLI (`agy`):** Not installed on `PATH`
- **Global MCP config:** Intentionally **not** modified by Phase 8 automation.

## 2. Working Workspace Configuration

Place `.agents/mcp_config.json` at the **opened project root** (not only inside a nested `.demo/` folder — placing it only inside a nested folder does not register `phomber-mcp` when the parent project is opened). Use absolute paths for `command`, `args[0]`, and `PHOMBER_HOME`:

```json
{
  "mcpServers": {
    "phomber-mcp": {
      "command": "<ABSOLUTE_PATH_TO_NODE>",
      "args": ["<ABSOLUTE_PATH_TO_REPO>/dist/index.js"],
      "env": {
        "PHOMBER_HOME": "<ABSOLUTE_PATH_TO_REPO>/.demo/workspace",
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

> **Path & trust note:** Confirm **Workspace Trust** if prompted, then restart Antigravity App or start a fresh conversation. Optional `"tools": { "server_info": { "eager": true } }` eager-loads `server_info`; remove that block if a host version rejects it. Exclude machine-specific `.agents/mcp_config.json` from Git and npm packaging.

## 3. Manual Verification Steps (Fresh Antigravity Session)

1. Run `npm run build && npm run demo:setup && npm run demo:verify`.
2. Open `.demo/` in a fresh Antigravity App session (confirm workspace trust when prompted).
3. If `phomber-mcp` is not auto-discovered from `.agents/mcp_config.json`, add the snippet from `.demo/.agents/mcp_config.json` via Antigravity's MCP Manager and reload.
4. Confirm exactly **7 tools** appear under `phomber-mcp`: `server_info`, `list_reports`, `get_report`, `get_evidence`, `get_citations`, `search_reports`, `compare_report_versions`.
5. Run the 8 natural-language test prompts in [DEMO.md](DEMO.md) (approve tool prompts normally — do **not** globally auto-approve).
6. To test `standard` mode afterwards, swap `PHOMBER_MCP_PRIVACY_MODE` to `"standard"` (see `.demo/mcp_config.standard.json`) and restart the MCP server session.
7. Run `npm run demo:clean` when finished to remove `.demo/`.

## 4. Verification Status (Updated Phase 9)

- **Configuration prepared & validated:** Yes (project-root `.agents/mcp_config.json` pointing strictly to `.demo/workspace`).
- **SDK & STDIO subprocess tested:** Yes (all 7 tools, `strict` + `standard`, session restart).
- **Live Antigravity App `2.43.0` + Gemini Helium (`strict` mode):** **Verified (user-observed acceptance run)**:
  - `server_info` returned `ready`.
  - `list_reports` returned 3 synthetic reports.
  - `search_reports` returned 2 Project Helios matches.
  - `get_report` returned structured report metadata.
  - `get_evidence` returned 5 evidence records.
  - `get_citations` identified quarantined Crossref attribution.
  - `compare_report_versions` compared 2 valid historical revisions.
  - Corrupted revision was rejected with `INTEGRITY_MISMATCH`.
  - Conflicting findings, rejected evidence, stale reviews, and attribution limitations were identified while sensitive narrative data was withheld.
- **Not yet live-verified:** `standard` privacy mode in a live Antigravity session, `agy` CLI, other MCP hosts, Linux, macOS, and Node 22.
