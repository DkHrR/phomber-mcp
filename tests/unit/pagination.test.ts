import { describe, expect, it } from "vitest";
import {
  MAX_CURSOR_LENGTH,
  computeCursorBindingHash,
  decodeCursor,
  encodeCursor,
  paginateSlice,
} from "../../src/utils/pagination.js";

describe("pagination utilities", () => {
  it("paginates slices deterministically across pages using opaque bound cursors", () => {
    const items = ["r1", "r2", "r3", "r4", "r5"];
    const binding = computeCursorBindingHash("list_reports", { sort: "updated_at", status: null });

    const page1 = paginateSlice(items, { limit: 2, bindingHash: binding });
    expect(page1.items).toEqual(["r1", "r2"]);
    expect(page1.pagination).toMatchObject({
      limit: 2,
      returned: 2,
      total: 5,
      has_more: true,
    });
    expect(typeof page1.pagination.next_cursor).toBe("string");

    const page2 = paginateSlice(items, {
      limit: 2,
      cursor: page1.pagination.next_cursor!,
      bindingHash: binding,
    });
    expect(page2.items).toEqual(["r3", "r4"]);
    expect(page2.pagination.has_more).toBe(true);

    const page3 = paginateSlice(items, {
      limit: 2,
      cursor: page2.pagination.next_cursor!,
      bindingHash: binding,
    });
    expect(page3.items).toEqual(["r5"]);
    expect(page3.pagination.has_more).toBe(false);
    expect(page3.pagination.next_cursor).toBeNull();

    // Ensure cursors contain no raw paths or query strings.
    const decoded = Buffer.from(page1.pagination.next_cursor!, "base64url").toString("utf8");
    expect(decoded).not.toContain("list_reports");
    expect(decoded).not.toContain("updated_at");
    expect(decoded).not.toContain("/");
  });

  it("handles empty collections cleanly and rejects mismatched/malformed/stale cursors", () => {
    const bindingA = computeCursorBindingHash("list_reports", { status: "complete" });
    const bindingB = computeCursorBindingHash("list_reports", { status: "partial" });

    const empty = paginateSlice([], { limit: 10, bindingHash: bindingA });
    expect(empty.items).toEqual([]);
    expect(empty.pagination.total).toBe(0);
    expect(empty.pagination.next_cursor).toBeNull();

    const cursorA = encodeCursor(1, bindingA);
    expect(() => decodeCursor(cursorA, bindingB)).toThrowError(
      expect.objectContaining({ code: "INVALID_CURSOR" }),
    );
    expect(() => decodeCursor("", bindingA)).toThrowError(
      expect.objectContaining({ code: "INVALID_CURSOR" }),
    );
    expect(() => decodeCursor("x".repeat(MAX_CURSOR_LENGTH + 1), bindingA)).toThrowError(
      expect.objectContaining({ code: "INVALID_CURSOR" }),
    );
    expect(() => decodeCursor("not!base64url", bindingA)).toThrowError(
      expect.objectContaining({ code: "INVALID_CURSOR" }),
    );

    const badVersion = Buffer.from(JSON.stringify({ v: 2, o: 0, f: bindingA })).toString(
      "base64url",
    );
    expect(() => decodeCursor(badVersion, bindingA)).toThrowError(
      expect.objectContaining({ code: "INVALID_CURSOR" }),
    );

    // Offset past end of shrunk collection is stale.
    expect(() =>
      paginateSlice(["only-one"], { limit: 5, cursor: cursorA, bindingHash: bindingA }),
    ).toThrowError(expect.objectContaining({ code: "INVALID_CURSOR" }));

    // Invalid encodeCursor inputs and non-canonical/non-JSON base64url payloads.
    expect(() => encodeCursor(-1, bindingA)).toThrowError(
      expect.objectContaining({ code: "INVALID_CURSOR" }),
    );
    expect(() => encodeCursor(0, "bad-hash")).toThrowError(
      expect.objectContaining({ code: "INVALID_CURSOR" }),
    );
    const nonJson = Buffer.from("{bad-json", "utf8").toString("base64url");
    expect(() => decodeCursor(nonJson, bindingA)).toThrowError(
      expect.objectContaining({ code: "INVALID_CURSOR" }),
    );
    const nonCanonical = Buffer.from(JSON.stringify({ v: 1, o: 0, f: bindingA })).toString(
      "base64url",
    );
    // Flip a padding bit on last char when length % 4 !== 0 to test canonical round-trip check.
    const tamperedB64 = nonCanonical.slice(0, -1) + (nonCanonical.endsWith("A") ? "B" : "A");
    expect(() => decodeCursor(tamperedB64, bindingA)).toThrowError(
      expect.objectContaining({ code: "INVALID_CURSOR" }),
    );
    // HMAC binding differs when hmacKey or privacy_mode changes.
    const keyA = Buffer.alloc(32, 0x11);
    const keyB = Buffer.alloc(32, 0x22);
    const hmacStandardA = computeCursorBindingHash(
      "list_reports",
      { privacy_mode: "standard", status: "complete" },
      keyA,
    );
    const hmacStrictA = computeCursorBindingHash(
      "list_reports",
      { privacy_mode: "strict", status: "complete" },
      keyA,
    );
    const hmacStandardB = computeCursorBindingHash(
      "list_reports",
      { privacy_mode: "standard", status: "complete" },
      keyB,
    );
    expect(hmacStandardA).not.toBe(hmacStrictA);
    expect(hmacStandardA).not.toBe(hmacStandardB);
    expect(hmacStandardA).not.toBe(
      computeCursorBindingHash("list_reports", { privacy_mode: "standard", status: "complete" }),
    );
    expect(() => decodeCursor(encodeCursor(1, hmacStandardA), hmacStrictA)).toThrowError(
      expect.objectContaining({ code: "INVALID_CURSOR" }),
    );
    expect(() => decodeCursor(encodeCursor(1, hmacStandardA), hmacStandardB)).toThrowError(
      expect.objectContaining({ code: "INVALID_CURSOR" }),
    );
  });
});
