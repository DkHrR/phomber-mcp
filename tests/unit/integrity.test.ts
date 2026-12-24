import { describe, expect, it } from "vitest";
import {
  assertContentHash,
  canonicalJSON,
  contentHash,
  findingFingerprint,
} from "../../src/domain/integrity.js";
import referenceVectors from "../fixtures/upstream-reference-vectors.json" with { type: "json" };

describe("integrity (verified against pinned upstream commit 94ffbeb72d2efaefc476fe7f13d167f981d26a1b)", () => {
  it("matches upstream canonicalJSON and SHA-256 reference vectors exactly", () => {
    const { simple, unicodeKeys, snapshotPayload } = referenceVectors.vectors;

    expect(canonicalJSON(simple.input)).toBe(simple.expected_canonical);
    expect(contentHash(simple.input)).toBe(simple.expected_sha256);

    expect(canonicalJSON(unicodeKeys.input)).toBe(unicodeKeys.expected_canonical);
    expect(contentHash(unicodeKeys.input)).toBe(unicodeKeys.expected_sha256);

    expect(canonicalJSON(snapshotPayload.input)).toBe(snapshotPayload.expected_canonical);
    expect(contentHash(snapshotPayload.input)).toBe(snapshotPayload.expected_sha256);
  });

  it("matches upstream undefined-property and array-element serialization vector", () => {
    const programmatic = { b: undefined, a: 1, c: [1, { keep: "yes", drop: undefined }] };
    expect(canonicalJSON(programmatic)).toBe(
      referenceVectors.vectors.withUndefined.expected_canonical,
    );
    expect(contentHash(programmatic)).toBe(referenceVectors.vectors.withUndefined.expected_sha256);
    expect(canonicalJSON([1, undefined, 3])).toBe("[1,null,3]");
  });

  it("matches upstream findingFingerprint reference vector exactly", () => {
    const vector = referenceVectors.vectors.findingFingerprint;
    expect(findingFingerprint(vector.investigation, vector.finding)).toBe(vector.expected_sha256);
  });

  it("preserves array ordering and safely handles __proto__ keys without prototype mutation", () => {
    expect(canonicalJSON([2, 1])).not.toBe(canonicalJSON([1, 2]));
    const parsedWithProto: unknown = JSON.parse('{"b":1,"__proto__":{"polluted":true}}');
    const serialized = canonicalJSON(parsedWithProto);
    expect(serialized).toBe('{"__proto__":{"polluted":true},"b":1}');
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });

  it("rejects mismatched hashes via assertContentHash without mutating input", () => {
    const payload = referenceVectors.vectors.snapshotPayload.input;
    const expected = referenceVectors.vectors.snapshotPayload.expected_sha256;

    expect(assertContentHash(payload, expected)).toBe(expected);
    expect(() => assertContentHash({ ...payload, content: "tampered" }, expected)).toThrowError(
      expect.objectContaining({ code: "INTEGRITY_MISMATCH" }),
    );
    expect(() => assertContentHash(payload, "bad-hash")).toThrowError(
      expect.objectContaining({ code: "INVALID_CONTENT_HASH" }),
    );
  });
});
