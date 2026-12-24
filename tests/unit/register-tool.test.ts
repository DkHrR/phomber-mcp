import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod/v4";
import { WorkspaceError } from "../../src/errors/workspace-error.js";
import { ToolRegistry, registerReadOnlyTool } from "../../src/server/register-tool.js";
import { ResourceGuard } from "../../src/server/resource-guard.js";
import { createStderrLogger } from "../../src/utils/logger.js";

function makeHarness(logSink: string[] = []) {
  const server = new McpServer(
    { name: "test-server", version: "0.0.1" },
    { capabilities: { tools: {} } },
  );
  const registry = new ToolRegistry();
  const logger = createStderrLogger("info", { write: (chunk) => logSink.push(chunk) });
  return { server, registry, logger };
}

describe("ToolRegistry and registerReadOnlyTool", () => {
  it("rejects duplicate, blank, padded tool names, and missing metadata", () => {
    const { server, registry, logger } = makeHarness();
    const env = { deps: {}, logger, maxResponseBytes: 4096 };
    const schema = z.object({ value: z.string() }).strict();

    registerReadOnlyTool(server, registry, env, {
      name: "unique_tool",
      title: "Unique Tool",
      description: "First registration.",
      inputSchema: schema,
      outputSchema: schema,
      handler: (input) => input,
    });

    expect(registry.has("unique_tool")).toBe(true);
    expect(registry.list()).toEqual(["unique_tool"]);

    expect(() =>
      registerReadOnlyTool(server, registry, env, {
        name: "unique_tool",
        title: "Duplicate Tool",
        description: "Should fail.",
        inputSchema: schema,
        outputSchema: schema,
        handler: (input) => input,
      }),
    ).toThrow(/already registered/);

    expect(() => registry.claim("   ")).toThrow(/non-empty/);
    expect(() => registry.claim(" padded ")).toThrow(/non-empty/);

    expect(() =>
      registerReadOnlyTool(server, registry, env, {
        name: "no_title",
        title: "   ",
        description: "Missing title.",
        inputSchema: schema,
        outputSchema: schema,
        handler: (input) => input,
      }),
    ).toThrow(/non-empty title/);

    expect(() =>
      registerReadOnlyTool(server, registry, env, {
        name: "no_desc",
        title: "No Desc",
        description: "",
        inputSchema: schema,
        outputSchema: schema,
        handler: (input) => input,
      }),
    ).toThrow(/non-empty description/);
  });

  it("maps WorkspaceError and unknown errors safely without logging tool arguments", async () => {
    const logs: string[] = [];
    const { server, registry, logger } = makeHarness(logs);
    const env = { deps: {}, logger, maxResponseBytes: 4096 };
    const inputSchema = z.object({ secretArg: z.string() }).strict();
    const outputSchema = z.object({ ok: z.boolean() }).strict();

    registerReadOnlyTool(server, registry, env, {
      name: "workspace_fail",
      title: "Workspace Fail",
      description: "Throws WorkspaceError.",
      inputSchema,
      outputSchema,
      handler: () => {
        throw new WorkspaceError("REPORT_NOT_FOUND", "/abs/secret/path");
      },
    });

    registerReadOnlyTool(server, registry, env, {
      name: "unexpected_fail",
      title: "Unexpected Fail",
      description: "Throws raw Error.",
      inputSchema,
      outputSchema,
      handler: () => {
        throw new Error("UNEXPECTED_SECRET_EXCEPTION");
      },
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "unit-client", version: "0.0.1" });
    await server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const wsErr = await client.callTool({
        name: "workspace_fail",
        arguments: { secretArg: "SENSITIVE_ARG_VALUE_ABC" },
      });
      expect(wsErr.isError).toBe(true);
      expect(wsErr.structuredContent).toMatchObject({ error: { code: "REPORT_NOT_FOUND" } });
      expect(JSON.stringify(wsErr)).not.toContain("/abs/secret/path");

      const rawErr = await client.callTool({
        name: "unexpected_fail",
        arguments: { secretArg: "SENSITIVE_ARG_VALUE_XYZ" },
      });
      expect(rawErr.isError).toBe(true);
      expect(rawErr.structuredContent).toMatchObject({ error: { code: "INTERNAL_ERROR" } });
      expect(JSON.stringify(rawErr)).not.toContain("UNEXPECTED_SECRET_EXCEPTION");

      const combinedLogs = logs.join("");
      expect(combinedLogs).toContain("REPORT_NOT_FOUND");
      expect(combinedLogs).toContain("INTERNAL_ERROR");
      expect(combinedLogs).not.toContain("SENSITIVE_ARG_VALUE_ABC");
      expect(combinedLogs).not.toContain("SENSITIVE_ARG_VALUE_XYZ");
      expect(combinedLogs).not.toContain("/abs/secret/path");
      expect(combinedLogs).not.toContain("UNEXPECTED_SECRET_EXCEPTION");
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("honors AbortSignal cancellation before and after handler execution", async () => {
    const { server, registry, logger } = makeHarness();
    const env = { deps: {}, logger, maxResponseBytes: 4096 };
    const handlerSpy = vi.fn(() => ({ ok: true }));

    const registered = registerReadOnlyTool(server, registry, env, {
      name: "cancel_check",
      title: "Cancel Check",
      description: "Verifies AbortSignal cancellation handling.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({ ok: z.boolean() }).strict(),
      handler: handlerSpy,
    });

    const controller = new AbortController();
    controller.abort();

    const callback = registered.handler as unknown as (
      args: Record<string, never>,
      ctx: { mcpReq: { signal: AbortSignal } },
    ) => Promise<{ isError?: boolean; structuredContent?: unknown }>;

    const preAborted = await callback({}, { mcpReq: { signal: controller.signal } });
    expect(preAborted.isError).toBe(true);
    expect(preAborted.structuredContent).toMatchObject({ error: { code: "REQUEST_CANCELLED" } });
    expect(handlerSpy).not.toHaveBeenCalled();

    const midController = new AbortController();
    const midRegistered = registerReadOnlyTool(server, registry, env, {
      name: "cancel_mid",
      title: "Cancel Mid",
      description: "Aborts during handler execution.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({ ok: z.boolean() }).strict(),
      handler: () => {
        midController.abort();
        return { ok: true };
      },
    });
    const midCallback = midRegistered.handler as unknown as (
      args: Record<string, never>,
      ctx: { mcpReq: { signal: AbortSignal } },
    ) => Promise<{ isError?: boolean; structuredContent?: unknown }>;

    const midAborted = await midCallback({}, { mcpReq: { signal: midController.signal } });
    expect(midAborted.isError).toBe(true);
    expect(midAborted.structuredContent).toMatchObject({ error: { code: "REQUEST_CANCELLED" } });

    // Phase 4 corrective regression A: local safeParse fallback returns INVALID_INPUT (not INTERNAL_ERROR).
    const invalidFallbackRegistered = registerReadOnlyTool(server, registry, env, {
      name: "invalid_fallback",
      title: "Invalid Fallback",
      description: "Verifies local input validation fallback.",
      inputSchema: z.object({ count: z.number().int() }).strict(),
      outputSchema: z.object({ ok: z.boolean() }).strict(),
      handler: () => ({ ok: true }),
    });
    const invalidCallback = invalidFallbackRegistered.handler as unknown as (
      args: Record<string, unknown>,
      ctx: { mcpReq: { signal: AbortSignal } },
    ) => Promise<{ isError?: boolean; structuredContent?: unknown }>;
    const invalidResult = await invalidCallback(
      { count: "not-a-number" },
      { mcpReq: { signal: new AbortController().signal } },
    );
    expect(invalidResult.isError).toBe(true);
    expect(invalidResult.structuredContent).toMatchObject({ error: { code: "INVALID_INPUT" } });

    // Phase 4 corrective regression B: thrown abort errors return REQUEST_CANCELLED only when aborted,
    // while unrelated errors remain mapped normally.
    const throwAbortCtrl = new AbortController();
    const throwAbortRegistered = registerReadOnlyTool(server, registry, env, {
      name: "throw_abort",
      title: "Throw Abort",
      description: "Calls signal.throwIfAborted() inside handler.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({ ok: z.boolean() }).strict(),
      handler: (_input, context) => {
        throwAbortCtrl.abort();
        context.signal.throwIfAborted();
        return { ok: true };
      },
    });
    const throwAbortCb = throwAbortRegistered.handler as unknown as (
      args: Record<string, never>,
      ctx: { mcpReq: { signal: AbortSignal } },
    ) => Promise<{ isError?: boolean; structuredContent?: unknown }>;
    const thrownAbortRes = await throwAbortCb({}, { mcpReq: { signal: throwAbortCtrl.signal } });
    expect(thrownAbortRes.isError).toBe(true);
    expect(thrownAbortRes.structuredContent).toMatchObject({
      error: { code: "REQUEST_CANCELLED" },
    });

    // AbortError thrown when signal is NOT aborted must remain INTERNAL_ERROR.
    const spuriousAbortRegistered = registerReadOnlyTool(server, registry, env, {
      name: "spurious_abort",
      title: "Spurious Abort",
      description: "Throws AbortError without cancelled request signal.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({ ok: z.boolean() }).strict(),
      handler: () => {
        const err = new Error("internal fetch abort");
        err.name = "AbortError";
        throw err;
      },
    });
    const spuriousAbortCb = spuriousAbortRegistered.handler as unknown as (
      args: Record<string, never>,
      ctx: { mcpReq: { signal: AbortSignal } },
    ) => Promise<{ isError?: boolean; structuredContent?: unknown }>;
    const spuriousRes = await spuriousAbortCb(
      {},
      { mcpReq: { signal: new AbortController().signal } },
    );
    expect(spuriousRes.isError).toBe(true);
    expect(spuriousRes.structuredContent).toMatchObject({ error: { code: "INTERNAL_ERROR" } });

    // Unrelated WorkspaceError thrown after abort must preserve its genuine code.
    const unrelatedCtrl = new AbortController();
    unrelatedCtrl.abort();
    const unrelatedRegistered = registerReadOnlyTool(server, registry, env, {
      name: "unrelated_while_aborted",
      title: "Unrelated While Aborted",
      description: "Preserves non-abort error codes.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({ ok: z.boolean() }).strict(),
      handler: () => {
        throw new WorkspaceError("REPORT_NOT_FOUND", "missing");
      },
    });
    const unrelatedCb = unrelatedRegistered.handler as unknown as (
      args: Record<string, never>,
      ctx: { mcpReq: { signal: AbortSignal } },
    ) => Promise<{ isError?: boolean; structuredContent?: unknown }>;
    // Note: pre-handler guard catches aborted before invoking handler; verify directly via mid-handler abort:
    const midUnrelatedCtrl = new AbortController();
    const midUnrelatedRegistered = registerReadOnlyTool(server, registry, env, {
      name: "mid_unrelated_abort",
      title: "Mid Unrelated Abort",
      description: "Throws REPORT_NOT_FOUND after signal aborts mid-handler.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({ ok: z.boolean() }).strict(),
      handler: () => {
        midUnrelatedCtrl.abort();
        throw new WorkspaceError("REPORT_NOT_FOUND", "missing");
      },
    });
    const midUnrelatedCb = midUnrelatedRegistered.handler as unknown as (
      args: Record<string, never>,
      ctx: { mcpReq: { signal: AbortSignal } },
    ) => Promise<{ isError?: boolean; structuredContent?: unknown }>;
    const midUnrelatedRes = await midUnrelatedCb(
      {},
      { mcpReq: { signal: midUnrelatedCtrl.signal } },
    );
    expect(midUnrelatedRes.isError).toBe(true);
    expect(midUnrelatedRes.structuredContent).toMatchObject({
      error: { code: "REPORT_NOT_FOUND" },
    });
    expect(unrelatedCb).toBeDefined();

    // SDK wire-level check: SDK v2 returns an error result (`isError: true`) for malformed tool args.
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "abort-wire-client", version: "0.0.1" });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const wireInvalid = await client.callTool({
        name: "invalid_fallback",
        arguments: { count: "bad" },
      });
      expect(wireInvalid.isError).toBe(true);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("maps resourceGuard timeout (return and throw) and RATE_LIMITED cleanly", async () => {
    const { server, registry, logger } = makeHarness();
    const guard = new ResourceGuard({
      maxConcurrentRequests: 1,
      maxRequestsPerMinute: 10,
      requestTimeoutMs: 100,
    });
    const env = { deps: {}, logger, maxResponseBytes: 4096, resourceGuard: guard };

    const slowReturn = registerReadOnlyTool(server, registry, env, {
      name: "slow_return",
      title: "Slow Return",
      description: "Resolves after timeout expires.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({ ok: z.boolean() }).strict(),
      handler: async () => {
        await new Promise((r) => setTimeout(r, 150));
        return { ok: true };
      },
    });
    const slowThrow = registerReadOnlyTool(server, registry, env, {
      name: "slow_throw",
      title: "Slow Throw",
      description: "Rejects after timeout expires.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({ ok: z.boolean() }).strict(),
      handler: async (_input, context) => {
        await new Promise((r) => setTimeout(r, 150));
        context.signal.throwIfAborted();
        return { ok: true };
      },
    });

    const slowReturnCb = slowReturn.handler as unknown as (
      args: Record<string, never>,
      ctx: { mcpReq: { signal: AbortSignal } },
    ) => Promise<{ isError?: boolean; structuredContent?: unknown }>;
    const slowThrowCb = slowThrow.handler as unknown as (
      args: Record<string, never>,
      ctx: { mcpReq: { signal: AbortSignal } },
    ) => Promise<{ isError?: boolean; structuredContent?: unknown }>;

    const retRes = await slowReturnCb({}, { mcpReq: { signal: new AbortController().signal } });
    expect(retRes.isError).toBe(true);
    expect(retRes.structuredContent).toMatchObject({ error: { code: "REQUEST_TIMEOUT" } });

    // Lease remains held until slowReturn's underlying 150ms sleep genuinely settles.
    const stillBusy = await slowThrowCb({}, { mcpReq: { signal: new AbortController().signal } });
    expect(stillBusy.isError).toBe(true);
    expect(stillBusy.structuredContent).toMatchObject({ error: { code: "RATE_LIMITED" } });

    await new Promise((r) => setTimeout(r, 80));

    const throwRes = await slowThrowCb({}, { mcpReq: { signal: new AbortController().signal } });
    expect(throwRes.isError).toBe(true);
    expect(throwRes.structuredContent).toMatchObject({ error: { code: "REQUEST_TIMEOUT" } });

    await new Promise((r) => setTimeout(r, 80));

    // Concurrency limit enforced via ResourceGuard.
    const slowFirst = slowReturnCb({}, { mcpReq: { signal: new AbortController().signal } });
    const rateLimited = await slowReturnCb(
      {},
      { mcpReq: { signal: new AbortController().signal } },
    );
    expect(rateLimited.isError).toBe(true);
    expect(rateLimited.structuredContent).toMatchObject({ error: { code: "RATE_LIMITED" } });
    await slowFirst;
    await new Promise((r) => setTimeout(r, 80));
  });
});
