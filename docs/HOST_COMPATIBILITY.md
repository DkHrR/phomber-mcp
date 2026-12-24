# Host Compatibility Matrix: `phomber-mcp`

This table strictly separates **configuration prepared**, **configuration validated**, **SDK tested**, **real host connected**, and **real agent workflow completed**. No host is marked tested unless actually executed.

| Host / Tool | Config Format | Config Prepared | Config Validated | SDK / Protocol Tested | Real Host Connected | Real Agent Workflow Completed |
| --- | --- | --- | --- | --- | --- | --- |
| **MCP SDK v2 Client (`@modelcontextprotocol/client@2.6.0`)** | STDIO / `InMemoryTransport` | Yes | Yes | **Yes** (`standard` + `strict`, all 7 tools) | N/A (SDK) | N/A (SDK) |
| **Tarball raw JSON-RPC STDIO (`scripts/smoke-install.mjs`)** | `--omit=dev` install | Yes | Yes | **Yes** (`standard` + `strict`, all 7 tools) | N/A (script) | N/A (script) |
| **Antigravity App (`2.43.0` + Gemini Helium)** | Project-root `.agents/mcp_config.json` (`mcpServers`) | Yes | Yes | Via SDK | **Yes (user-observed)** | **Yes — `strict` mode** (all 7 tools verified against synthetic Project Helios demo; `standard` live pending) |
| **Antigravity CLI (`agy`)** | `~/.gemini/config/mcp_config.json` | Yes | No (`agy` not installed locally) | Via SDK | **No** (not installed) | **No** |
| **Official MCP Inspector** | STDIO CLI | Documented | No (not installed locally) | No | **No** (not installed) | **No** |
| **Claude Desktop** | `claude_desktop_config.json` (`mcpServers`) | Yes ([AGENT_INTEGRATION.md](AGENT_INTEGRATION.md)) | No | Via SDK | **No** | **No** |
| **Cursor** | `.cursor/mcp.json` (`mcpServers`) | Yes ([AGENT_INTEGRATION.md](AGENT_INTEGRATION.md)) | No | Via SDK | **No** | **No** |
| **VS Code** | `.vscode/mcp.json` (`servers`, `type: "stdio"`) | Yes ([AGENT_INTEGRATION.md](AGENT_INTEGRATION.md)) | No | Via SDK | **No** | **No** |
| **Codex CLI** | `config.toml` (`[mcp_servers.phomber-mcp]`) | Yes ([AGENT_INTEGRATION.md](AGENT_INTEGRATION.md)) | No | Via SDK | **No** | **No** |

> **Scope of live verification:** Live MCP execution is verified **only** on Antigravity App `2.43.0` with Gemini Helium in **`strict` privacy mode** on Windows 10 (x64). Other hosts, operating systems, and live `standard`-mode workflows have **not** been executed yet.
