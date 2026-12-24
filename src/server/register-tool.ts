import type {
  CallToolResult,
  McpServer,
  RegisteredTool,
  ServerContext,
  ToolAnnotations,
} from "@modelcontextprotocol/server";
import type { z } from "zod/v4";
import { createSanitizedToolError, mapErrorToToolResult } from "../errors/mcp-error-mapper.js";
import type { Logger } from "../utils/logger.js";
import type { ResourceGuard } from "./resource-guard.js";
import { formatToolSuccess, type ResponsePolicy } from "./response.js";

/**
 * Immutable MCP tool annotations enforced on every tool registered through
 * `registerReadOnlyTool()`.
 */
export const READ_ONLY_TOOL_ANNOTATIONS: Readonly<ToolAnnotations> = Object.freeze({
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
});

export interface ToolHandlerContext<TDeps> {
  readonly deps: TDeps;
  readonly signal: AbortSignal;
  readonly logger: Logger;
}

export interface ReadOnlyToolDefinition<
  TInputSchema extends z.ZodType,
  TOutputSchema extends z.ZodType,
  TDeps,
> {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: TInputSchema;
  readonly outputSchema: TOutputSchema;
  readonly handler: (
    input: z.output<TInputSchema>,
    context: ToolHandlerContext<TDeps>,
  ) => z.input<TOutputSchema> | Promise<z.input<TOutputSchema>>;
}

export interface ToolRegistrationEnvironment<TDeps> {
  readonly deps: TDeps;
  readonly logger: Logger;
  readonly maxResponseBytes: number;
  readonly responsePolicy?: ResponsePolicy;
  readonly resourceGuard?: ResourceGuard;
}

/**
 * Per-server registry preventing duplicate tool registrations without any
 * module-level mutable state.
 */
export class ToolRegistry {
  private readonly registeredNames = new Set<string>();

  claim(name: string): void {
    const trimmed = name.trim();
    if (trimmed.length === 0 || trimmed !== name) {
      throw new Error("Tool name must be a non-empty trimmed string.");
    }
    if (this.registeredNames.has(name)) {
      throw new Error(`Tool "${name}" is already registered on this server instance.`);
    }
    this.registeredNames.add(name);
  }

  has(name: string): boolean {
    return this.registeredNames.has(name);
  }

  list(): readonly string[] {
    return Object.freeze([...this.registeredNames]);
  }
}

function isAbortCancellation(error: unknown, signal: AbortSignal): boolean {
  if (!signal.aborted) {
    return false;
  }
  if (signal.reason !== undefined && error === signal.reason) {
    return true;
  }
  if (error instanceof Error && error.name === "AbortError") {
    return true;
  }
  if (typeof error === "object" && error !== null && "code" in error) {
    return error.code === "ABORT_ERR";
  }
  return false;
}

function raceWithAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(
      signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"),
    );
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(
        signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"),
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error instanceof Error ? error : new Error("Tool handler failed."));
      },
    );
  });
}

function attachReadOnlyTool(
  server: McpServer,
  name: string,
  title: string,
  description: string,
  inputSchema: z.ZodType,
  outputSchema: z.ZodType,
  executor: (args: unknown, ctx: ServerContext) => Promise<CallToolResult>,
): RegisteredTool {
  return server.registerTool(
    name,
    {
      title,
      description,
      inputSchema,
      outputSchema,
      annotations: { ...READ_ONLY_TOOL_ANNOTATIONS },
    },
    executor,
  );
}

/**
 * Registers a typed, read-only MCP tool using the official SDK v2 `registerTool` API.
 * Enforces unique names, Zod v4 input/output validation, read-only annotations,
 * cancellation checks, response-size budgeting, sanitized error mapping, and
 * privacy-safe diagnostic logging (never logs tool arguments or report contents).
 */
export function registerReadOnlyTool<
  TInputSchema extends z.ZodType,
  TOutputSchema extends z.ZodType,
  TDeps,
>(
  server: McpServer,
  registry: ToolRegistry,
  env: ToolRegistrationEnvironment<TDeps>,
  definition: ReadOnlyToolDefinition<TInputSchema, TOutputSchema, TDeps>,
): RegisteredTool {
  if (definition.title.trim().length === 0) {
    throw new Error(`Tool "${definition.name}" must define a non-empty title.`);
  }
  if (definition.description.trim().length === 0) {
    throw new Error(`Tool "${definition.name}" must define a non-empty description.`);
  }

  registry.claim(definition.name);

  return attachReadOnlyTool(
    server,
    definition.name,
    definition.title,
    definition.description,
    definition.inputSchema,
    definition.outputSchema,
    async (args, ctx) => {
      let lease: ReturnType<ResourceGuard["acquire"]> | undefined;
      let handoffToWorkSettlement = false;
      try {
        if (ctx.mcpReq.signal.aborted) {
          return createSanitizedToolError("REQUEST_CANCELLED");
        }

        const parsedInput = definition.inputSchema.safeParse(args);
        if (!parsedInput.success) {
          env.logger.warn(`Tool "${definition.name}" received invalid input.`);
          return createSanitizedToolError("INVALID_INPUT");
        }

        lease = env.resourceGuard?.acquire(ctx.mcpReq.signal);
        const activeSignal = lease?.signal ?? ctx.mcpReq.signal;

        // Retain the ResourceGuard lease until underlying work genuinely settles,
        // even when we deliver REQUEST_TIMEOUT or REQUEST_CANCELLED immediately.
        const workPromise = Promise.resolve().then(() =>
          definition.handler(parsedInput.data, {
            deps: env.deps,
            signal: activeSignal,
            logger: env.logger,
          }),
        );
        const activeLease = lease;
        let settledWork: Promise<z.input<TOutputSchema>>;
        if (activeLease !== undefined) {
          handoffToWorkSettlement = true;
          settledWork = workPromise.finally(() => {
            activeLease.release();
          });
          // Suppress unhandledRejection if work rejects after timeout/cancel already returned.
          settledWork.catch(() => undefined);
        } else {
          settledWork = workPromise;
        }

        const output =
          activeLease !== undefined
            ? await raceWithAbort(settledWork, activeSignal)
            : await settledWork;

        if (activeLease?.timedOut() === true) {
          return createSanitizedToolError("REQUEST_TIMEOUT");
        }
        if (ctx.mcpReq.signal.aborted || activeSignal.aborted) {
          return createSanitizedToolError("REQUEST_CANCELLED");
        }

        const formatted = formatToolSuccess(definition.outputSchema, output, {
          maxResponseBytes: env.maxResponseBytes,
          ...(env.responsePolicy !== undefined ? { policy: env.responsePolicy } : {}),
        });

        if (formatted.isError === true) {
          const errorObj = (
            formatted.structuredContent as { error?: { code?: string } } | undefined
          )?.error;
          const code = typeof errorObj?.code === "string" ? errorObj.code : "UNKNOWN";
          env.logger.warn(`Tool "${definition.name}" returned a sanitized error result (${code}).`);
        }

        return formatted;
      } catch (error: unknown) {
        if (lease?.timedOut() === true) {
          env.logger.warn(`Tool "${definition.name}" timed out (REQUEST_TIMEOUT).`);
          return createSanitizedToolError("REQUEST_TIMEOUT");
        }
        if (isAbortCancellation(error, ctx.mcpReq.signal)) {
          env.logger.warn(`Tool "${definition.name}" was cancelled (REQUEST_CANCELLED).`);
          return createSanitizedToolError("REQUEST_CANCELLED");
        }
        const mapped = mapErrorToToolResult(error);
        env.logger.warn(`Tool "${definition.name}" failed with code ${mapped.code}.`);
        return mapped.result;
      } finally {
        if (!handoffToWorkSettlement) {
          lease?.release();
        }
      }
    },
  );
}
