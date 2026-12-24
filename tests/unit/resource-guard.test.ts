import { afterEach, describe, expect, it, vi } from "vitest";
import { ResourceGuard } from "../../src/server/resource-guard.js";

describe("ResourceGuard", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("enforces maxConcurrentRequests, sliding per-minute rate limit, and idempotent release", () => {
    const guard = new ResourceGuard({
      maxConcurrentRequests: 2,
      maxRequestsPerMinute: 3,
      requestTimeoutMs: 5_000,
    });
    const controller = new AbortController();

    const lease1 = guard.acquire(controller.signal, 1_000);
    const lease2 = guard.acquire(controller.signal, 2_000);
    expect(lease1.timedOut()).toBe(false);

    // Concurrency cap reached.
    expect(() => guard.acquire(controller.signal, 3_000)).toThrowError(
      expect.objectContaining({ code: "RATE_LIMITED" }),
    );

    // Releasing twice is idempotent and frees exactly one slot.
    lease1.release();
    lease1.release();

    const lease3 = guard.acquire(controller.signal, 4_000);
    lease2.release();
    lease3.release();

    // Per-minute rate cap reached inside the 60s window.
    expect(() => guard.acquire(controller.signal, 5_000)).toThrowError(
      expect.objectContaining({ code: "RATE_LIMITED" }),
    );

    // After sliding past the first timestamp, a new lease succeeds.
    const lease4 = guard.acquire(controller.signal, 61_001);
    lease4.release();
  });

  it("propagates parent abort and triggers REQUEST_TIMEOUT cleanly", () => {
    vi.useFakeTimers();
    const guard = new ResourceGuard({
      maxConcurrentRequests: 2,
      maxRequestsPerMinute: 10,
      requestTimeoutMs: 250,
    });

    // Pre-aborted parent rejects immediately.
    const preAborted = new AbortController();
    preAborted.abort();
    expect(() => guard.acquire(preAborted.signal)).toThrowError(
      expect.objectContaining({ code: "REQUEST_CANCELLED" }),
    );

    // Parent abort mid-flight aborts lease signal without marking timeout.
    const parent = new AbortController();
    const abortedLease = guard.acquire(parent.signal);
    parent.abort(new Error("client cancelled"));
    expect(abortedLease.signal.aborted).toBe(true);
    expect(abortedLease.timedOut()).toBe(false);
    abortedLease.release();

    // Timeout marks timedOut() === true and aborts lease signal.
    const activeParent = new AbortController();
    const timeoutLease = guard.acquire(activeParent.signal);
    vi.advanceTimersByTime(250);
    expect(timeoutLease.signal.aborted).toBe(true);
    expect(timeoutLease.timedOut()).toBe(true);
    timeoutLease.release();
  });
});
