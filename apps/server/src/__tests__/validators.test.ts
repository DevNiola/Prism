import { describe, it, expect } from "vitest";
import {
  validateHexHash,
  validateNetwork,
  validateString,
  checkDepth,
  ValidatorError,
  MAX_HASH_LENGTH,
} from "../validators/schemas";
import { validateReplayRequest } from "../validators/replay.validator";

// ---------------------------------------------------------------------------
// Helper: build deeply nested object
// ---------------------------------------------------------------------------
function buildNested(depth: number): unknown {
  if (depth === 0) return "leaf";
  return { child: buildNested(depth - 1) };
}

// ===========================================================================
// validateHexHash — property / fuzz coverage
// ===========================================================================
describe("validateHexHash — happy path", () => {
  it("accepts a standard 64-char tx hash", () => {
    const hash = "a".repeat(64);
    expect(validateHexHash(hash)).toBe(hash);
  });

  it("accepts a 0x-prefixed hash", () => {
    const hash = "0x" + "b".repeat(40);
    expect(validateHexHash(hash)).toBe(hash);
  });

  it("accepts mixed-case hex", () => {
    const hash = "aAbBcCdDeEfF0123456789";
    expect(validateHexHash(hash)).toBe(hash);
  });
});

describe("validateHexHash — adversarial inputs", () => {
  const rejectCases: [string, unknown][] = [
    ["empty string", ""],
    ["whitespace only", "   "],
    ["non-hex characters", "xyz_not_hex"],
    ["SQL injection attempt", "'; DROP TABLE sessions; --"],
    ["script injection", "<script>alert(1)</script>"],
    ["null byte", "abc\x00def"],
    ["unicode emoji", "abc🔥def"],
    ["oversized hash", "a".repeat(MAX_HASH_LENGTH + 1)],
    ["number type", 12345],
    ["null", null],
    ["array", ["abc"]],
    ["object", { hash: "abc" }],
    ["boolean", true],
    ["path traversal", "../../../etc/passwd"],
    ["CRLF injection", "abc\r\ndef"],
    ["null character in string", "abc\0def"],
  ];

  for (const [name, input] of rejectCases) {
    it(`rejects ${name}`, () => {
      expect(() => validateHexHash(input)).toThrow(ValidatorError);
    });
  }

  it("throws ValidatorError with structured errors array", () => {
    try {
      validateHexHash("not-hex!");
    } catch (err) {
      expect(err).toBeInstanceOf(ValidatorError);
      const ve = err as ValidatorError;
      expect(ve.errors).toBeInstanceOf(Array);
      expect(ve.errors.length).toBeGreaterThan(0);
      expect(ve.errors[0]).toHaveProperty("field");
      expect(ve.errors[0]).toHaveProperty("message");
      expect(ve.errors[0]).toHaveProperty("code");
    }
  });
});

// ===========================================================================
// validateNetwork — adversarial inputs
// ===========================================================================
describe("validateNetwork — adversarial inputs", () => {
  const rejectCases: [string, unknown][] = [
    ["empty string", ""],
    ["spaces", "main net"],
    ["special chars", "mainnet!@#"],
    ["unicode null", "mainnet\u0000"],
    ["null", null],
    ["array", []],
    ["number", 42],
    ["oversized", "n".repeat(65)],
    ["CRLF", "main\r\nnet"],
    ["slash", "main/net"],
  ];

  for (const [name, input] of rejectCases) {
    it(`rejects ${name}`, () => {
      expect(() => validateNetwork(input)).toThrow(ValidatorError);
    });
  }

  it("accepts valid network names", () => {
    expect(validateNetwork("mainnet")).toBe("mainnet");
    expect(validateNetwork("testnet")).toBe("testnet");
    expect(validateNetwork("test-net")).toBe("test-net");
    expect(validateNetwork("test_net_2")).toBe("test_net_2");
  });
});

// ===========================================================================
// validateString — basic coverage
// ===========================================================================
describe("validateString", () => {
  it("accepts a normal string", () => {
    expect(validateString("hello", "field")).toBe("hello");
  });

  it("rejects non-string types", () => {
    expect(() => validateString(42, "field")).toThrow(ValidatorError);
    expect(() => validateString(null, "field")).toThrow(ValidatorError);
  });

  it("rejects strings over the max length", () => {
    expect(() => validateString("a".repeat(257), "field")).toThrow(ValidatorError);
  });

  it("accepts a string right at the max length", () => {
    expect(validateString("a".repeat(256), "field")).toHaveLength(256);
  });

  it("respects a custom maxLength", () => {
    expect(() => validateString("abcde", "field", 4)).toThrow(ValidatorError);
    expect(validateString("abcd", "field", 4)).toBe("abcd");
  });
});

// ===========================================================================
// checkDepth — deeply nested JSON
// ===========================================================================
describe("checkDepth — nesting limits", () => {
  it("accepts objects within depth limit", () => {
    expect(() => checkDepth(buildNested(5), 10)).not.toThrow();
  });

  it("rejects objects exceeding depth limit", () => {
    expect(() => checkDepth(buildNested(15), 10)).toThrow(ValidatorError);
  });

  it("accepts deeply nested arrays within limit", () => {
    const arr: unknown[] = [[[[["leaf"]]]]];
    expect(() => checkDepth(arr, 10)).not.toThrow();
  });

  it("rejects arrays exceeding depth", () => {
    // Build array nested 15 levels deep
    let a: unknown = "leaf";
    for (let i = 0; i < 15; i++) a = [a];
    expect(() => checkDepth(a, 10)).toThrow(ValidatorError);
  });

  it("throws ValidatorError with DEPTH_EXCEEDED code", () => {
    try {
      checkDepth(buildNested(15), 5);
    } catch (err) {
      expect(err).toBeInstanceOf(ValidatorError);
      const ve = err as ValidatorError;
      expect(ve.errors[0].code).toBe("DEPTH_EXCEEDED");
    }
  });
});

// ===========================================================================
// validateReplayRequest — full request validation
// ===========================================================================
describe("validateReplayRequest — happy path", () => {
  it("accepts a minimal valid request", () => {
    const result = validateReplayRequest({ txHash: "a".repeat(64), network: "mainnet" });
    expect(result.txHash).toBe("a".repeat(64));
    expect(result.network).toBe("mainnet");
  });

  it("accepts request with valid options", () => {
    const result = validateReplayRequest({
      txHash: "a".repeat(64),
      network: "testnet",
      options: { verbosity: "verbose", timeout: 5000 },
    });
    expect(result.options?.verbosity).toBe("verbose");
    expect(result.options?.timeout).toBe(5000);
  });

  it("accepts request with no options field", () => {
    const result = validateReplayRequest({ txHash: "deadbeef", network: "testnet" });
    expect(result.options).toBeUndefined();
  });

  it("accepts all valid verbosity values", () => {
    for (const v of ["minimal", "standard", "verbose"] as const) {
      const result = validateReplayRequest({
        txHash: "a".repeat(64),
        network: "mainnet",
        options: { verbosity: v },
      });
      expect(result.options?.verbosity).toBe(v);
    }
  });
});

describe("validateReplayRequest — adversarial inputs", () => {
  const fuzzCases: [string, unknown][] = [
    ["null body", null],
    ["array body", []],
    ["string body", "injection"],
    ["empty object", {}],
    ["missing network", { txHash: "a".repeat(64) }],
    ["missing txHash", { network: "mainnet" }],
    ["wrong txHash type", { txHash: 12345, network: "mainnet" }],
    ["wrong network type", { txHash: "a".repeat(64), network: 999 }],
    ["invalid verbosity", { txHash: "a".repeat(64), network: "mainnet", options: { verbosity: "ultra" } }],
    ["invalid timeout — negative", { txHash: "a".repeat(64), network: "mainnet", options: { timeout: -1 } }],
    ["invalid timeout — string", { txHash: "a".repeat(64), network: "mainnet", options: { timeout: "fast" } }],
    ["invalid timeout — Infinity", { txHash: "a".repeat(64), network: "mainnet", options: { timeout: Infinity } }],
    ["deeply nested body", { txHash: "a".repeat(64), network: "mainnet", extra: buildNested(15) }],
    ["non-hex txHash", { txHash: "not-hex!!!", network: "mainnet" }],
    ["oversized txHash", { txHash: "a".repeat(200), network: "mainnet" }],
    ["options as array", { txHash: "a".repeat(64), network: "mainnet", options: [] }],
    ["unicode in txHash", { txHash: "abc\u0041\u{1F600}", network: "mainnet" }],
    // A body whose only fields are __proto__ (no valid txHash/network)
    ["prototype pollution — fields only", JSON.parse('{"__proto__":{"admin":true}}')],
  ];

  for (const [name, input] of fuzzCases) {
    it(`rejects ${name} cleanly without unhandled exception`, () => {
      expect(() => validateReplayRequest(input)).toThrow(ValidatorError);
    });
  }
});

// ===========================================================================
// Regression fixtures — specific findings from the fuzz corpus
// ===========================================================================
describe("Regression fixtures", () => {
  it("REG-001: empty txHash string does not bypass hex check", () => {
    expect(() => validateHexHash("")).toThrow(ValidatorError);
  });

  it("REG-002: txHash with only whitespace is rejected", () => {
    expect(() => validateHexHash("   ")).toThrow(ValidatorError);
  });

  it("REG-003: network with space is rejected (prevents header injection)", () => {
    expect(() => validateNetwork("main net")).toThrow(ValidatorError);
  });

  it("REG-004: Infinity timeout is rejected", () => {
    expect(() =>
      validateReplayRequest({
        txHash: "a".repeat(64),
        network: "mainnet",
        options: { timeout: Infinity },
      }),
    ).toThrow(ValidatorError);
  });

  it("REG-005: NaN timeout is rejected", () => {
    expect(() =>
      validateReplayRequest({
        txHash: "a".repeat(64),
        network: "mainnet",
        options: { timeout: NaN },
      }),
    ).toThrow(ValidatorError);
  });
});
