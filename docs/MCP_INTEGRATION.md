# MCP Server Integration: `phomber-mcp`

> **Phase 8 Status:** All seven production read-only tools are registered with timely `REQUEST_TIMEOUT` / `REQUEST_CANCELLED` delivery via `raceWithAbort()` (retaining the `ResourceGuard` lease until underlying work genuinely settles). See [HOST_COMPATIBILITY.md](HOST_COMPATIBILITY.md) and [ANTIGRAVITY.md](ANTIGRAVITY.md) for host setup and verification status.

---

## 1. Architecture Diagram

```mermaid
flowchart TD
    Host["MCP Client (AI Agent / Host)"] <-->|"JSON-RPC over STDIO (stdout pure)"| Entry["src/index.ts (serveStdio + signal lifecycle)"]
    Entry --> Factory["src/server.ts (createServer / createServerInstance)"]
    Compose["src/server/compose.ts (createAppDependencies)"] --> Factory
    Config["src/config/server.ts (resolveServerConfig)"] --> Compose
    Logger["src/utils/logger.ts (createStderrLogger)"] --> Compose
    Reader["src/workspace/reader.ts (PhomberWorkspaceReader)"] --> Compose
    Adapter["src/adapters/phomber-adapter.ts (PhomberDataAdapter)"] --> Compose

    Factory --> Registry["ToolRegistry (per-instance duplicate guard)"]
    Factory --> RegHelper["src/server/register-tool.ts (registerReadOnlyTool)"]
    RegHelper --> ServerInfo["src/tools/server-info.ts"]
    RegHelper --> Tools6["6 Read-Only Investigation Tools"]

    RegHelper --> Guard["src/server/resource-guard.ts (concurrency / RPM / timeout)"]
    RegHelper --> Cancel["AbortSignal check (ctx.mcpReq.signal)"]
    RegHelper --> Resp["src/server/response.ts (formatToolSuccess + UTF-8 byte budget)"]
    RegHelper --> Policy["ResponsePolicy (defense-in-depth sanitizeText)"]
    RegHelper --> ErrMap["src/errors/mcp-error-mapper.ts (mapErrorToToolResult)"]
    ErrMap --> Stderr["stderr only (error codes only, zero args/paths)"]
```

---

## 2. Server Lifecycle

1. **Startup (`src/index.ts`):** Calls `createAppDependencies()` once. Any invalid configuration fails cleanly before opening STDIO, logs a static error code to `stderr`, and sets `process.exitCode = 1`.
2. **Transport binding:** Calls `serveStdio(() => createServer({ dependencies }), { onerror })` from `@modelcontextprotocol/server/stdio`. Zero startup banners or workspace reads occur during initialization.
3. **Missing workspace tolerance:** Because `resolveServerConfig()` and `PhomberWorkspaceReader` perform no filesystem checks during construction, `server_info` stays operational even when `PHOMBER_HOME` does not exist.
4. **Shutdown:** Attaches `process.once("SIGINT", ...)` and `process.once("SIGTERM", ...)`. On first signal, removes both listeners, guards against re-entry, awaits `handle.close()`, and logs only a static failure line if close rejects.

---

## 3. Dependency Composition (`src/server/compose.ts`)

`createAppDependencies(options?)` builds an immutable `AppDependencies` bundle with explicit injection points (no globals, no singletons, no service locators):

| Field | Default | Injectable Override |
| --- | --- | --- |
| `config` | `resolveServerConfig(configInput, runtime)` | `config` |
| `metadata` | `PACKAGE_METADATA` (`package.json`) | `metadata` |
| `logger` | `createStderrLogger(config.logLevel)` | `logger` |
| `reader` | `new PhomberWorkspaceReader(config.workspace, readerDeps)` | `reader` |
| `adapter` | `createPhomberAdapter(reader, { complexityLimits })` | `adapter` |
| `responsePolicy` | `createDefenseInDepthResponsePolicy(privacyPolicy)` | `responsePolicy` |
| `privacyPolicy` | `createPrivacyPolicy(config.privacyMode)` | `privacyPolicy` |
| `resourceGuard` | `new ResourceGuard(config.resourceLimits)` | `resourceGuard` |

---

## 4. Tool Registration Conventions (`src/server/register-tool.ts`)

Future Phase 5 tools register through `registerReadOnlyTool(server, registry, env, definition)`:

- **Unique names:** `ToolRegistry.claim(name)` rejects empty, whitespace-padded, or duplicate tool names per server instance.
- **Required metadata:** Non-empty `title` and `description`.
- **Schemas:** Explicit Zod v4 `inputSchema` and `outputSchema` (object-shaped output required for MCP `structuredContent`).
- **Annotations:** Always enforces `{ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }`.
- **Cancellation:** Checks `ctx.mcpReq.signal.aborted` (the SDK v2 `ServerContext` request signal) before and after handler execution, returning `REQUEST_CANCELLED` without running further formatting.
- **Input validation:** SDK v2 rejects unknown tools and malformed argument shapes with `ProtocolError(InvalidParams)`. Inside the wrapper, `definition.inputSchema.safeParse(args)` provides defense in depth before invoking the handler.
- **Diagnostic logging:** Logs only tool names and sanitized error codes — never tool arguments, report IDs, paths, or report contents.

> **Phase 4 corrective fixes applied in Phase 5:** Local `inputSchema.safeParse()` fallback now returns `INVALID_INPUT` (instead of `INTERNAL_ERROR`). In the `catch` block, `isAbortCancellation(error, ctx.mcpReq.signal)` returns `REQUEST_CANCELLED` only when `ctx.mcpReq.signal.aborted` is true and the thrown error matches `signal.reason`, `AbortError`, or `ABORT_ERR` — preserving genuine unrelated errors. Note that `@modelcontextprotocol/server@2.6.0` returns `{ isError: true, content: [...] }` (rather than throwing a JSON-RPC error) for wire-level invalid tool arguments.

> **Production isolation:** `createServer()` registers the seven approved production tools only. Test-only tools live strictly inside `tests/` and are passed via `createServerInstance(deps, [registrar])` in integration tests.

---

## 5. Error Mapping Table (`src/errors/mcp-error-mapper.ts`)

Protocol-level errors (unknown tool, invalid JSON-RPC, invalid argument shape) remain handled by MCP SDK v2. Tool execution failures return `{ isError: true, content: [{ type: "text", text }], structuredContent: { error: { code, category, message, retryable } } }` with static, server-authored messages:

| Code | Category | Retryable | Summary |
| --- | --- | --- | --- |
| `INVALID_CONFIGURATION` | `configuration` | No | Invalid server/workspace configuration |
| `WORKSPACE_NOT_FOUND` | `not_found` | No | Configured PH0MBER workspace missing |
| `INVALID_REPORT_ID` | `invalid_argument` | No | Report ID format invalid |
| `INVALID_CONTENT_HASH` | `invalid_argument` | No | Content hash format invalid |
| `PATH_NOT_ALLOWED` | `security` | No | Path outside allowlist / traversal rejected |
| `UNSAFE_FILE_TYPE` | `security` | No | Symlink, junction, non-regular file, or `nlink !== 1n` |
| `REPORT_NOT_FOUND` | `not_found` | No | Report, revision, snapshot missing or deleted |
| `FILE_TOO_LARGE` | `limit` | No | Input file exceeds configured byte limit |
| `INVALID_ENCODING` | `schema` | No | Invalid UTF-8 |
| `INVALID_JSON` | `schema` | No | Empty or malformed JSON |
| `PERMISSION_DENIED` | `security` | No | Read access denied by OS |
| `FILE_CHANGED` | `integrity` | Yes | File modified during read |
| `READ_FAILED` | `internal` | Yes | Sanitized read or handle-close failure |
| `UNSUPPORTED_SCHEMA_VERSION` | `schema` | No | `schema_version !== "1.0"` |
| `SCHEMA_VALIDATION_FAILED` | `schema` | No | Schema or referential integrity failure |
| `INTEGRITY_MISMATCH` | `integrity` | No | SHA-256 digest mismatch |
| `REPORT_ID_MISMATCH` | `integrity` | No | Document `id` mismatches requested `reportId` |
| `DOCUMENT_TOO_COMPLEX` | `limit` | No | JSON depth/node/array/key/string limit exceeded |
| `INVALID_DOCUMENT_STRUCTURE` | `schema` | No | Non-object root, circular ref, or non-JSON value |
| `INVALID_INPUT` | `invalid_argument` | No | Local input validation fallback, invalid date range, >30 search terms, or cross-report diff |
| `INVALID_CURSOR` | `invalid_argument` | No | Malformed, mismatched-filter/mode, or stale pagination cursor |
| `RATE_LIMITED` | `limit` | Yes | Concurrency cap or sliding per-minute invocation cap reached |
| `REQUEST_TIMEOUT` | `limit` | Yes | Request execution exceeded `requestTimeoutMs` |
| `RESPONSE_TOO_LARGE` | `limit` | No | Serialized MCP response exceeds `maxResponseBytes` |
| `OUTPUT_VALIDATION_FAILED` | `internal` | No | Handler output failed `outputSchema` validation |
| `REQUEST_CANCELLED` | `cancelled` | Yes | `ctx.mcpReq.signal` aborted |
| `INTERNAL_ERROR` | `internal` | No | Unclassified unexpected error |

Every error payload is well under the 1 KiB minimum configurable response budget.

---

## 6. Response Budgeting (`src/server/response.ts`)

`formatToolSuccess(outputSchema, data, { maxResponseBytes, policy })`:

1. Applies optional `policy.transform(data)` (Phase 6 integration point for redaction and prompt-injection framing).
2. Validates the result against `outputSchema` and confirms `isPlainJsonObject(parsed.data)`.
3. Builds `{ content: [{ type: "text", text: JSON.stringify(parsed.data) }], structuredContent: parsed.data }`.
4. Measures the **entire serialized `CallToolResult` envelope** in UTF-8 bytes (`Buffer.byteLength(JSON.stringify(result), "utf8")`), accurately counting duplicated text + structured payloads and multi-byte Unicode.
5. If total bytes exceed `maxResponseBytes`, returns a compact `RESPONSE_TOO_LARGE` error result — **never** truncates JSON mid-stream.

---

## 7. Server Configuration Options (`src/config/server.ts`)

All configuration is server-side only (MCP tool arguments can never override workspace roots or security limits):

| Environment Variable | Default | Allowed Range / Values | Notes |
| --- | --- | --- | --- |
| `PHOMBER_HOME` | `~/.phomber` (`%USERPROFILE%\.phomber`) | Valid path | Must not contain null bytes or Windows ADS/device prefixes |
| `PHOMBER_MCP_MAX_FILE_BYTES` | `16 MiB` (inv/rev), `4 MiB` (snapshot) | `1,024` – `33,554,432` | Capped to `16 MiB` for snapshots |
| `PHOMBER_MCP_MAX_RESPONSE_BYTES` | `65,536` (64 KiB) | `1,024` – `524,288` (512 KiB) | Total UTF-8 bytes of serialized `CallToolResult` |
| `PHOMBER_MCP_PRIVACY_MODE` | `standard` | `standard`, `strict` | Immutable server-side privacy policy (no `off` / unredacted mode) |
| `PHOMBER_MCP_MAX_CONCURRENT_REQUESTS` | `4` | `1` – `32` | Max concurrent active tool invocations |
| `PHOMBER_MCP_MAX_REQUESTS_PER_MINUTE` | `120` | `1` – `600` | Sliding 60-second invocation cap |
| `PHOMBER_MCP_REQUEST_TIMEOUT_MS` | `15,000` | `100` – `60,000` | Per-request execution timeout |
| `PHOMBER_MCP_LOG_LEVEL` | `error` | `silent`, `error`, `warn`, `info` | Writes single-line sanitized messages to `stderr` only |

Input file limits (`maxInvestigationBytes`, `maxRevisionBytes`, `maxSnapshotBytes`, `maxDirectoryEntries`) and JSON complexity limits (`maxDepth`, `maxNodes`, `maxArrayLength`, `maxObjectKeys`, `maxStringLength`) are also injectable programmatically via `ServerConfigInput`.

---

## 8. Guidelines for Phase 5 Investigation Tools

1. Consume `context.deps.adapter` (`PhomberDataAdapter`) only — never import `node:fs` or bypass `WorkspaceReaderPort`.
2. Define explicit allowlisted Zod v4 output schemas; never pass raw `Investigation` or snapshot objects directly to `formatToolSuccess()`.
3. Paginate large collections so responses fit comfortably under the default 64 KiB budget (accounting for duplicated `text` + `structuredContent`).
4. Check `context.signal.aborted` inside multi-report loops (e.g., `list_reports`, `search_reports`).
5. Never log tool arguments, subject names, report IDs, or excerpts.
