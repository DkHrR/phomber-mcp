import { ToolApplicationError } from "../errors/mcp-error-mapper.js";

export interface ResourceLimits {
  readonly maxConcurrentRequests: number;
  readonly maxRequestsPerMinute: number;
  readonly requestTimeoutMs: number;
}

export const DEFAULT_MAX_CONCURRENT_REQUESTS = 4;
export const MAX_CONFIGURABLE_CONCURRENT_REQUESTS = 32;
export const DEFAULT_MAX_REQUESTS_PER_MINUTE = 120;
export const MAX_CONFIGURABLE_REQUESTS_PER_MINUTE = 600;
export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
export const MIN_CONFIGURABLE_REQUEST_TIMEOUT_MS = 100;
export const MAX_CONFIGURABLE_REQUEST_TIMEOUT_MS = 60_000;

export const DEFAULT_RESOURCE_LIMITS: ResourceLimits = Object.freeze({
  maxConcurrentRequests: DEFAULT_MAX_CONCURRENT_REQUESTS,
  maxRequestsPerMinute: DEFAULT_MAX_REQUESTS_PER_MINUTE,
  requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
});

export interface ExecutionLease {
  readonly signal: AbortSignal;
  readonly timedOut: () => boolean;
  readonly release: () => void;
}

/**
 * Lightweight, local, in-memory guard enforcing bounded concurrency, sliding
 * per-minute invocation rate, and per-request timeout propagation for STDIO
 * tool execution. Uses zero external services or persistent storage.
 */
export class ResourceGuard {
  private readonly limits: ResourceLimits;
  private readonly recentTimestamps: number[] = [];
  private activeCount = 0;

  constructor(limits: ResourceLimits = DEFAULT_RESOURCE_LIMITS) {
    this.limits = Object.freeze({ ...limits });
  }

  acquire(parentSignal: AbortSignal, nowMs: number = Date.now()): ExecutionLease {
    if (parentSignal.aborted) {
      throw new ToolApplicationError("REQUEST_CANCELLED");
    }

    const windowStart = nowMs - 60_000;
    while (this.recentTimestamps.length > 0 && this.recentTimestamps[0]! <= windowStart) {
      this.recentTimestamps.shift();
    }

    if (this.recentTimestamps.length >= this.limits.maxRequestsPerMinute) {
      throw new ToolApplicationError("RATE_LIMITED");
    }

    if (this.activeCount >= this.limits.maxConcurrentRequests) {
      throw new ToolApplicationError("RATE_LIMITED");
    }

    this.recentTimestamps.push(nowMs);
    this.activeCount += 1;

    const controller = new AbortController();
    let didTimeout = false;
    let released = false;

    const onParentAbort = (): void => {
      controller.abort(parentSignal.reason);
    };
    parentSignal.addEventListener("abort", onParentAbort, { once: true });

    const timer = setTimeout(() => {
      didTimeout = true;
      controller.abort(new DOMException("Request timed out", "TimeoutError"));
    }, this.limits.requestTimeoutMs);
    timer.unref();

    return {
      signal: controller.signal,
      timedOut: () => didTimeout,
      release: () => {
        if (released) {
          return;
        }
        released = true;
        clearTimeout(timer);
        parentSignal.removeEventListener("abort", onParentAbort);
        this.activeCount = Math.max(0, this.activeCount - 1);
      },
    };
  }
}
