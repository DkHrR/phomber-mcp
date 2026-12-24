import { describe, expect, it } from "vitest";
import {
  DEFAULT_JSON_COMPLEXITY_LIMITS,
  assertJsonComplexity,
  resolveJsonComplexityLimits,
} from "../../src/security/json-complexity.js";

describe("resolveJsonComplexityLimits", () => {
  it("returns frozen defaults and validates overrides", () => {
    expect(resolveJsonComplexityLimits()).toEqual(DEFAULT_JSON_COMPLEXITY_LIMITS);
    expect(Object.isFrozen(DEFAULT_JSON_COMPLEXITY_LIMITS)).toBe(true);

    expect(resolveJsonComplexityLimits({ maxDepth: 8 }).maxDepth).toBe(8);
    expect(() => resolveJsonComplexityLimits({ maxDepth: 0 })).toThrowError(
      expect.objectContaining({ code: "INVALID_CONFIGURATION" }),
    );
    expect(() => resolveJsonComplexityLimits({ maxDepth: 1000 })).toThrowError(
      expect.objectContaining({ code: "INVALID_CONFIGURATION" }),
    );
  });
});

describe("assertJsonComplexity", () => {
  it("accepts normal nested plain JSON structures including Unicode and null", () => {
    expect(() =>
      assertJsonComplexity({
        text: "héllo 🚀",
        ok: true,
        empty: null,
        items: [1, 2, { nested: [3, 4] }],
      }),
    ).not.toThrow();
  });

  it("rejects excessive nesting depth iteratively without stack overflow", () => {
    let deep: unknown = { leaf: true };
    for (let i = 0; i < 5_000; i += 1) {
      deep = { next: deep };
    }
    expect(() => assertJsonComplexity(deep)).toThrowError(
      expect.objectContaining({ code: "DOCUMENT_TOO_COMPLEX" }),
    );
  });

  it("rejects excessive node count, array length, object keys, and string/key lengths", () => {
    const limits = resolveJsonComplexityLimits({
      maxDepth: 10,
      maxNodes: 10,
      maxArrayLength: 5,
      maxObjectKeys: 4,
      maxStringLength: 10,
    });

    expect(() => assertJsonComplexity([1, 2, 3, 4, 5, 6], limits)).toThrowError(
      expect.objectContaining({ code: "DOCUMENT_TOO_COMPLEX" }),
    );
    expect(() => assertJsonComplexity({ a: 1, b: 2, c: 3, d: 4, e: 5 }, limits)).toThrowError(
      expect.objectContaining({ code: "DOCUMENT_TOO_COMPLEX" }),
    );
    expect(() => assertJsonComplexity({ k: "01234567890" }, limits)).toThrowError(
      expect.objectContaining({ code: "DOCUMENT_TOO_COMPLEX" }),
    );
    expect(() => assertJsonComplexity({ "01234567890": 1 }, limits)).toThrowError(
      expect.objectContaining({ code: "DOCUMENT_TOO_COMPLEX" }),
    );
    expect(() =>
      assertJsonComplexity({ a: [1, 2, 3], b: [1, 2, 3], c: [1, 2, 3] }, limits),
    ).toThrowError(expect.objectContaining({ code: "DOCUMENT_TOO_COMPLEX" }));
  });

  it("rejects non-finite numbers, undefined, functions, non-plain objects, and cycles", () => {
    expect(() => assertJsonComplexity(Number.NaN)).toThrowError(
      expect.objectContaining({ code: "INVALID_DOCUMENT_STRUCTURE" }),
    );
    expect(() => assertJsonComplexity(Number.POSITIVE_INFINITY)).toThrowError(
      expect.objectContaining({ code: "INVALID_DOCUMENT_STRUCTURE" }),
    );
    expect(() => assertJsonComplexity({ a: undefined })).toThrowError(
      expect.objectContaining({ code: "INVALID_DOCUMENT_STRUCTURE" }),
    );
    expect(() => assertJsonComplexity(() => undefined)).toThrowError(
      expect.objectContaining({ code: "INVALID_DOCUMENT_STRUCTURE" }),
    );
    expect(() => assertJsonComplexity(new Date())).toThrowError(
      expect.objectContaining({ code: "INVALID_DOCUMENT_STRUCTURE" }),
    );

    const cyclic: Record<string, unknown> = {};
    cyclic["self"] = cyclic;
    expect(() => assertJsonComplexity(cyclic)).toThrowError(
      expect.objectContaining({ code: "INVALID_DOCUMENT_STRUCTURE" }),
    );
  });

  it("allows undefined only when allowUndefined is enabled for canonicalJSON parity", () => {
    expect(() =>
      assertJsonComplexity({ a: undefined }, undefined, { allowUndefined: true }),
    ).not.toThrow();
    expect(() => assertJsonComplexity({ a: undefined })).toThrowError(
      expect.objectContaining({ code: "INVALID_DOCUMENT_STRUCTURE" }),
    );
  });
});
