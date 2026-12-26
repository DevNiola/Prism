import { describe, it, expect } from "vitest";
import {
  issueToken,
  verifyToken,
  generateSecret,
  type AuthConfig,
} from "../middleware/auth";

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

function makeConfig(overrides: Partial<AuthConfig> = {}): AuthConfig {
  return {
    tokenTtlMs: 3_600_000,
    clockSkewMs: 30_000,
    secrets: ["test-secret"],
    ...overrides,
  };
}

function decodePayload(token: string) {
  const payloadB64 = token.split(".")[0];
  return JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
}

// ===========================================================================
// Token issuance
// ===========================================================================
describe("issueToken", () => {
  it("produces a two-part dot-separated token", () => {
    const token = issueToken("user-1", makeConfig());
    expect(token.split(".")).toHaveLength(2);
  });

  it("embeds the correct subject in the payload", () => {
    const token = issueToken("user-abc", makeConfig());
    expect(decodePayload(token).sub).toBe("user-abc");
  });

  it("sets exp = iat + tokenTtlMs", () => {
    const cfg = makeConfig({ tokenTtlMs: 60_000 });
    const before = Date.now();
    const token = issueToken("u", cfg);
    const after = Date.now();
    const payload = decodePayload(token);
    expect(payload.exp - payload.iat).toBe(60_000);
    expect(payload.iat).toBeGreaterThanOrEqual(before);
    expect(payload.iat).toBeLessThanOrEqual(after);
  });

  it("includes iat and exp as numbers", () => {
    const token = issueToken("u", makeConfig());
    const payload = decodePayload(token);
    expect(typeof payload.iat).toBe("number");
    expect(typeof payload.exp).toBe("number");
  });

  it("produces different tokens for different subjects", () => {
    const cfg = makeConfig();
    expect(issueToken("user-A", cfg)).not.toBe(issueToken("user-B", cfg));
  });
});

// ===========================================================================
// Verification — happy path
// ===========================================================================
describe("verifyToken — valid tokens", () => {
  it("accepts a freshly issued token", () => {
    const cfg = makeConfig();
    const token = issueToken("user-1", cfg);
    const result = verifyToken(token, cfg);
    expect(result.valid).toBe(true);
    if (result.valid) expect(result.payload.sub).toBe("user-1");
  });

  it("returns the full payload on success", () => {
    const cfg = makeConfig();
    const token = issueToken("user-xyz", cfg);
    const result = verifyToken(token, cfg);
    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(result.payload.sub).toBe("user-xyz");
      expect(typeof result.payload.iat).toBe("number");
      expect(typeof result.payload.exp).toBe("number");
    }
  });

  it("accepts a token within the clock-skew tolerance window", () => {
    const cfg = makeConfig({ clockSkewMs: 60_000 });
    const token = issueToken("u", cfg);
    // Verify 59 s in the future — still within skew
    const result = verifyToken(token, cfg, Date.now() + 59_000);
    expect(result.valid).toBe(true);
  });

  it("accepts a token signed by the retiring secret during rotation window", () => {
    const primary = "new-secret";
    const retiring = "old-secret";
    // Token was issued under the retiring secret
    const oldToken = issueToken("u", makeConfig({ secrets: [retiring] }));
    // Verifier accepts it because retiring key is still in the window
    const result = verifyToken(oldToken, makeConfig({ secrets: [primary, retiring] }));
    expect(result.valid).toBe(true);
  });

  it("accepts a token signed by the primary secret during rotation window", () => {
    const primary = "new-secret";
    const retiring = "old-secret";
    const newToken = issueToken("u", makeConfig({ secrets: [primary, retiring] }));
    const result = verifyToken(newToken, makeConfig({ secrets: [primary, retiring] }));
    expect(result.valid).toBe(true);
  });
});

// ===========================================================================
// Verification — expired tokens
// ===========================================================================
describe("verifyToken — expired tokens", () => {
  it("rejects a token past its expiry", () => {
    const cfg = makeConfig({ tokenTtlMs: 1_000, clockSkewMs: 0 });
    const token = issueToken("u", cfg);
    const result = verifyToken(token, cfg, Date.now() + 5_000);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.reason).toBe("expired");
  });

  it("rejects a zero-TTL token after 1 ms", () => {
    const cfg = makeConfig({ tokenTtlMs: 0, clockSkewMs: 0 });
    const token = issueToken("u", cfg);
    const result = verifyToken(token, cfg, Date.now() + 1_000);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.reason).toBe("expired");
  });

  it("accepts a token that is exactly at the skew boundary", () => {
    const cfg = makeConfig({ tokenTtlMs: 1_000, clockSkewMs: 500 });
    const token = issueToken("u", cfg);
    // exp + skew - 1 ms → still valid
    const result = verifyToken(token, cfg, Date.now() + 1_000 + 499);
    expect(result.valid).toBe(true);
  });

  it("rejects a token that is 1 ms past the skew boundary", () => {
    const cfg = makeConfig({ tokenTtlMs: 1_000, clockSkewMs: 500 });
    const token = issueToken("u", cfg);
    // exp + skew + 1 ms → expired
    const result = verifyToken(token, cfg, Date.now() + 1_000 + 501);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.reason).toBe("expired");
  });
});

// ===========================================================================
// Verification — not-yet-valid (future-issued) tokens
// ===========================================================================
describe("verifyToken — not_yet_valid tokens", () => {
  it("rejects a token with iat far in the future", () => {
    const cfg = makeConfig({ clockSkewMs: 30_000 });
    const token = issueToken("u", cfg);
    // Verify as if the clock is 60 s in the past — token appears future-issued
    const result = verifyToken(token, cfg, Date.now() - 60_000);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.reason).toBe("not_yet_valid");
  });
});

// ===========================================================================
// Verification — malformed tokens
// ===========================================================================
describe("verifyToken — malformed tokens", () => {
  const cfg = makeConfig();

  const cases: Array<[string, string]> = [
    ["empty string", ""],
    ["no dot separator", "nodottoken"],
    ["extra dots (3 parts)", "a.b.c"],
    ["only a dot", "."],
    ["empty payload with sig", ".abc"],
    ["payload with no sig", "abc."],
    ["non-base64url payload", "!!!.deadbeef"],
    [
      "valid base64 but non-JSON payload",
      Buffer.from("not-json").toString("base64url") + ".deadbeef",
    ],
    [
      "JSON payload missing sub",
      Buffer.from(
        JSON.stringify({ iat: Date.now(), exp: Date.now() + 10_000 }),
      ).toString("base64url") + ".deadbeef",
    ],
    [
      "JSON payload missing iat",
      Buffer.from(
        JSON.stringify({ sub: "u", exp: Date.now() + 10_000 }),
      ).toString("base64url") + ".deadbeef",
    ],
    [
      "JSON payload missing exp",
      Buffer.from(
        JSON.stringify({ sub: "u", iat: Date.now() }),
      ).toString("base64url") + ".deadbeef",
    ],
    [
      "sub is a number, not a string",
      Buffer.from(
        JSON.stringify({ sub: 42, iat: Date.now(), exp: Date.now() + 10_000 }),
      ).toString("base64url") + ".deadbeef",
    ],
  ];

  for (const [name, token] of cases) {
    it(`rejects: ${name}`, () => {
      const result = verifyToken(token, cfg);
      expect(result.valid).toBe(false);
      if (!result.valid) {
        expect(["malformed", "invalid_signature"]).toContain(result.reason);
      }
    });
  }
});

// ===========================================================================
// Verification — invalid signatures
// ===========================================================================
describe("verifyToken — invalid signatures", () => {
  it("rejects a token signed with the wrong secret", () => {
    const token = issueToken("u", makeConfig({ secrets: ["secret-A"] }));
    const result = verifyToken(token, makeConfig({ secrets: ["secret-B"] }));
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.reason).toBe("invalid_signature");
  });

  it("rejects a token with a tampered payload (different sub)", () => {
    const cfg = makeConfig();
    const [, sig] = issueToken("user-1", cfg).split(".");
    const tamperedPayload = Buffer.from(
      JSON.stringify({ sub: "attacker", iat: Date.now(), exp: Date.now() + 3_600_000 }),
    ).toString("base64url");
    const result = verifyToken(`${tamperedPayload}.${sig}`, cfg);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.reason).toBe("invalid_signature");
  });

  it("rejects a token with a truncated signature", () => {
    const cfg = makeConfig();
    const token = issueToken("u", cfg);
    const [payload, sig] = token.split(".");
    const result = verifyToken(`${payload}.${sig.slice(0, 10)}`, cfg);
    expect(result.valid).toBe(false);
  });

  it("rejects a token with an empty signature part", () => {
    const cfg = makeConfig();
    const token = issueToken("u", cfg);
    const [payload] = token.split(".");
    const result = verifyToken(`${payload}.`, cfg);
    expect(result.valid).toBe(false);
  });

  it("rejects when the retiring secret is fully removed after rotation", () => {
    const oldToken = issueToken("u", makeConfig({ secrets: ["secret-v1"] }));
    // Old secret has been retired — only new secret remains
    const result = verifyToken(oldToken, makeConfig({ secrets: ["secret-v2"] }));
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.reason).toBe("invalid_signature");
  });
});

// ===========================================================================
// Token value not in error output
// ===========================================================================
describe("verifyToken — token value never in output", () => {
  it("verifyToken result does not contain the raw token string", () => {
    const token = issueToken("u", makeConfig({ secrets: ["right-secret"] }));
    const result = verifyToken(token, makeConfig({ secrets: ["wrong-secret"] }));
    expect(JSON.stringify(result)).not.toContain(token);
  });

  it("reason codes are safe enum values, not token data", () => {
    const cfg = makeConfig();
    const result = verifyToken("bad.token", cfg);
    if (!result.valid) {
      const safeReasons = ["expired", "invalid_signature", "malformed", "not_yet_valid"];
      expect(safeReasons).toContain(result.reason);
    }
  });
});

// ===========================================================================
// Key rotation — full lifecycle
// ===========================================================================
describe("Token rotation — zero-downtime lifecycle", () => {
  it("supports full 4-phase rotation without downtime", () => {
    const v1 = "secret-v1";
    const v2 = "secret-v2";

    // Phase 1: system uses v1 only
    const tokenV1 = issueToken("u", makeConfig({ secrets: [v1] }));
    expect(verifyToken(tokenV1, makeConfig({ secrets: [v1] })).valid).toBe(true);

    // Phase 2: rotation starts — both secrets accepted
    const rotationCfg = makeConfig({ secrets: [v2, v1] });
    expect(verifyToken(tokenV1, rotationCfg).valid).toBe(true);

    // Phase 3: new tokens are issued under v2, still verifiable during overlap
    const tokenV2 = issueToken("u", rotationCfg);
    expect(verifyToken(tokenV2, rotationCfg).valid).toBe(true);

    // Phase 4: v1 retired — old tokens are now rejected
    const postRotationCfg = makeConfig({ secrets: [v2] });
    const afterRetirement = verifyToken(tokenV1, postRotationCfg);
    expect(afterRetirement.valid).toBe(false);
    if (!afterRetirement.valid) expect(afterRetirement.reason).toBe("invalid_signature");

    // New tokens still accepted after retirement
    expect(verifyToken(tokenV2, postRotationCfg).valid).toBe(true);
  });
});

// ===========================================================================
// Timing-shape tests
// ===========================================================================
describe("Timing safety", () => {
  it("verifyToken completes in bounded time for 100 invalid tokens", () => {
    const cfg = makeConfig();
    const start = performance.now();
    for (let i = 0; i < 100; i++) {
      verifyToken("invalid.token", cfg);
    }
    expect(performance.now() - start).toBeLessThan(1_000);
  });

  it("verifyToken completes in bounded time for 100 valid tokens", () => {
    const cfg = makeConfig();
    const token = issueToken("u", cfg);
    const start = performance.now();
    for (let i = 0; i < 100; i++) {
      verifyToken(token, cfg);
    }
    expect(performance.now() - start).toBeLessThan(1_000);
  });
});

// ===========================================================================
// generateSecret helper
// ===========================================================================
describe("generateSecret", () => {
  it("generates a 64-char hex string for 32 bytes (default)", () => {
    expect(generateSecret(32)).toMatch(/^[a-f0-9]{64}$/);
  });

  it("generates a 128-char hex string for 64 bytes", () => {
    expect(generateSecret(64)).toMatch(/^[a-f0-9]{128}$/);
  });

  it("generates unique secrets on each call", () => {
    expect(generateSecret()).not.toBe(generateSecret());
  });
});
