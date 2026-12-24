import { describe, expect, it } from "vitest";
import { sanitizeText, sanitizeUrl } from "../../src/security/output-privacy.js";

describe("output-privacy helpers", () => {
  it("strips ANSI/control/invisible/bidi characters and masks secrets before truncating", () => {
    const raw =
      "\u001b[31mhi\u001b[0m\u202e\u200b mail avery.secret@example.org tel +1-555-010-9999 key sk-DUMMYKEY1234567890ABCD Bearer abcdefghijklmnop";
    const result = sanitizeText(raw, 200);

    expect(result.text).not.toContain("\u001b");
    expect(result.text).not.toContain("\u202e");
    expect(result.text).not.toContain("\u200b");
    expect(result.text).not.toContain("avery.secret@example.org");
    expect(result.text).not.toContain("+1-555-010-9999");
    expect(result.text).not.toContain("sk-DUMMYKEY1234567890ABCD");
    expect(result.text).not.toContain("abcdefghijklmnop");
    expect(result.redactedCount).toBeGreaterThanOrEqual(4);

    // Ensure masking runs BEFORE truncation so a secret straddling cutoff cannot leak a prefix.
    const cutoff = sanitizeText("prefix sk-DUMMYKEY1234567890ABCD suffix", 16);
    expect(cutoff.truncated).toBe(true);
    expect(cutoff.text).not.toContain("sk-DUMMY");

    // Very short maxChars (<= ellipsis length) slices cleanly without overflowing.
    const tiny = sanitizeText("abcdef", 2);
    expect(tiny).toEqual({ text: "ab", redactedCount: 0, truncated: true });
  });

  it("masks private keys, data URLs, auth/cookie headers, JWTs, kv secrets, encoded emails, tel URIs, and local paths", () => {
    const samples = [
      ["-----BEGIN RSA PRIVATE KEY-----\nMIIEFAKE\n-----END RSA PRIVATE KEY-----", "MIIEFAKE"],
      ["data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==", "iVBORw0KGgo"],
      ["Authorization: Basic dXNlcjpwYXNz", "dXNlcjpwYXNz"],
      ["Proxy-Authorization: Bearer verysecretvalue123", "verysecretvalue123"],
      ["X-API-Key: fake-header-secret-999", "fake-header-secret-999"],
      ["Set-Cookie: sid=fake-cookie-val-111; HttpOnly", "fake-cookie-val-111"],
      ["Cookie: session=fake-cookie-val-222", "fake-cookie-val-222"],
      ["eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhdXRoLTEyMyJ9.sigFakeValue123", "sigFakeValue123"],
      ["token sk_live_DUMMYLIVE1234567890 glpat-DUMMYGLPAT1234567890", "DUMMYLIVE1234567890"],
      ["api_key=FAKE_ASSIGN_SECRET_777 session_id=FAKE_SESS_888", "FAKE_ASSIGN_SECRET_777"],
      ["mail avery%40example.invalid and bob&#64;example.invalid", "bob&#64;example.invalid"],
      [
        "mail carol&#x40;example.invalid and dave&commat;example.invalid",
        "dave&commat;example.invalid",
      ],
      ["tel:+1-555-010-2222", "555-010-2222"],
      ["path C:\\Users\\alice\\secret.json", "alice\\secret.json"],
      ["unc \\\\fileserver\\share\\private.json", "private.json"],
      ["posix /home/alice/.phomber/credentials.json", "credentials.json"],
    ] as const;

    for (const [raw, forbidden] of samples) {
      const res = sanitizeText(raw);
      expect(res.text, `failed to redact: ${raw}`).not.toContain(forbidden);
      expect(res.redactedCount, `expected redaction for: ${raw}`).toBeGreaterThanOrEqual(1);
    }

    // Header substitution preserves header label without exposing value.
    const authRes = sanitizeText("Authorization: Basic dXNlcjpwYXNz");
    expect(authRes.text).toBe("Authorization: [redacted]");
  });

  it("does not falsely mask ISO dates, UUIDs, hex hashes, or normal HTTPS paths", () => {
    const text =
      "2026-11-18 avery-example-00000000-0000-4000-8000-000000000001 0123456789abcdef https://example.org/home/page";
    const result = sanitizeText(text);
    expect(result.text).toBe(text);
    expect(result.redactedCount).toBe(0);
  });

  it("permits http/https URLs while redacting userinfo, query params, fragments, sensitive paths, and supporting originOnly", () => {
    const safe = sanitizeUrl("https://user:pass@example.org/p?api_key=SECRET123&page=2");
    expect(safe.unsafeScheme).toBe(false);
    expect(safe.sensitiveOmitted).toBe(false);
    expect(safe.url).toBe("https://example.org/p?api_key=REDACTED&page=2");
    expect(safe.url).not.toContain("user:pass");
    expect(safe.url).not.toContain("SECRET123");
    expect(safe.redactedCount).toBe(2);

    // Fragment with secret is stripped and marked sensitiveOmitted.
    const hashLeak = sanitizeUrl("https://example.org/doc#access_token=FRAG_SECRET_999");
    expect(hashLeak.url).toBe("https://example.org/doc");
    expect(hashLeak.sensitiveOmitted).toBe(true);
    expect(hashLeak.redactedCount).toBeGreaterThanOrEqual(1);

    // Encoded email in pathname collapses cleanly to origin.
    const pathLeak = sanitizeUrl("https://example.org/users/avery%40example.invalid/profile");
    expect(pathLeak.url).toBe("https://example.org");
    expect(pathLeak.sensitiveOmitted).toBe(true);
    expect(pathLeak.url).not.toContain("avery");

    // Malformed percent-encoding in pathname does not throw.
    const badPct = sanitizeUrl("https://example.org/%E0%A4%A/page");
    expect(badPct.unsafeScheme).toBe(false);

    // Strict mode originOnly returns origin only and sets sensitiveOmitted when details existed.
    const strictUrl = sanitizeUrl("https://user:pass@example.org/private/path?q=1#top", {
      originOnly: true,
    });
    expect(strictUrl).toEqual({
      url: "https://example.org",
      unsafeScheme: false,
      sensitiveOmitted: true,
      redactedCount: 1,
    });

    expect(sanitizeUrl("https://example.org/", { originOnly: true })).toEqual({
      url: "https://example.org",
      unsafeScheme: false,
      sensitiveOmitted: false,
      redactedCount: 0,
    });

    expect(sanitizeUrl("javascript:alert(1)")).toEqual({
      url: null,
      unsafeScheme: true,
      sensitiveOmitted: false,
      redactedCount: 0,
    });
    expect(sanitizeUrl("data:text/html,<script>alert(1)</script>").unsafeScheme).toBe(true);
    expect(sanitizeUrl("file:///etc/passwd").unsafeScheme).toBe(true);
    expect(sanitizeUrl("not a url").unsafeScheme).toBe(true);
  });
});
