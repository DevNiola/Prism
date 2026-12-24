import { describe, it, expect } from "vitest";
import {
  CONFIG_SCHEMA,
  ConfigValidationError,
  DEFAULT_DEV_JWT_SECRET,
  REDACTED_VALUE,
  assertValidConfig,
  getRedactedConfigDump,
  loadConfig,
  redactUrlCredentials,
} from "../config";

const VALID_PROD_SECRET = "s3cur3-pr0duct10n-jwt-s3cr3t-value-123456";

describe("Server configuration — fail-fast validation", () => {
  it("loads valid defaults in development mode", () => {
    const cfg = loadConfig({ NODE_ENV: "development" });
    expect(cfg.nodeEnv).toBe("development");
    expect(cfg.port).toBe(3001);
    expect(cfg.redisUrl).toBe("redis://localhost:6379");
    expect(cfg.corsOrigins).toEqual(["http://localhost:3000"]);
    expect(cfg.disableSessionAuth).toBe(false);
  });

  it("accumulates and reports EVERY offending key in a single ConfigValidationError", () => {
    let caught: unknown;
    try {
      loadConfig({
        NODE_ENV: "development",
        PORT: "99999",
        REDIS_URL: "http://not-redis.example.com",
        SOROBAN_RPC_URL: "ftp://invalid-protocol.example.com",
        LOG_LEVEL: "verbose",
        SESSION_TTL: "10",
        AI_TEMPERATURE: "9.5",
        RATE_LIMIT_REPLAY: "0",
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ConfigValidationError);
    const validationErr = caught as ConfigValidationError;
    const offendingKeys = validationErr.errors.map((e) => e.key);

    expect(offendingKeys).toContain("PORT");
    expect(offendingKeys).toContain("REDIS_URL");
    expect(offendingKeys).toContain("SOROBAN_RPC_URL");
    expect(offendingKeys).toContain("LOG_LEVEL");
    expect(offendingKeys).toContain("SESSION_TTL");
    expect(offendingKeys).toContain("AI_TEMPERATURE");
    expect(offendingKeys).toContain("RATE_LIMIT_REPLAY");
    expect(validationErr.message).toContain("PORT");
    expect(validationErr.message).toContain("REDIS_URL");
  });

  it("refuses to boot in production when required security settings are missing or unsafe", () => {
    let caught: unknown;
    try {
      loadConfig({
        NODE_ENV: "production",
        // Missing REDIS_URL, missing JWT_SECRET, wildcard CORS_ORIGINS, DISABLE_SESSION_AUTH=true
        CORS_ORIGINS: "*",
        DISABLE_SESSION_AUTH: "true",
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ConfigValidationError);
    const validationErr = caught as ConfigValidationError;
    const keys = validationErr.errors.map((e) => e.key);

    expect(keys).toContain("REDIS_URL");
    expect(keys).toContain("JWT_SECRET");
    expect(keys).toContain("CORS_ORIGINS");
    expect(keys).toContain("DISABLE_SESSION_AUTH");
  });

  it("rejects the default dev JWT_SECRET or short JWT_SECRET in production", () => {
    expect(() =>
      loadConfig({
        NODE_ENV: "production",
        REDIS_URL: "rediss://redis.internal:6380",
        JWT_SECRET: DEFAULT_DEV_JWT_SECRET,
        CORS_ORIGINS: "https://prism.example.com",
      }),
    ).toThrow(ConfigValidationError);

    expect(() =>
      loadConfig({
        NODE_ENV: "production",
        REDIS_URL: "rediss://redis.internal:6380",
        JWT_SECRET: "too-short-secret",
        CORS_ORIGINS: "https://prism.example.com",
      }),
    ).toThrow(ConfigValidationError);
  });

  it("boots cleanly in production when all required security settings are provided", () => {
    const cfg = loadConfig({
      NODE_ENV: "production",
      REDIS_URL: "rediss://redis.internal:6380",
      REDIS_PASSWORD: "super-secret-redis-password",
      JWT_SECRET: VALID_PROD_SECRET,
      CORS_ORIGINS: "https://prism.example.com,https://staging.example.com",
      AI_API_KEY: "sk-live-secret-api-key-999",
    });

    expect(() => assertValidConfig(cfg)).not.toThrow();
    expect(cfg.nodeEnv).toBe("production");
    expect(cfg.corsOrigins).toEqual([
      "https://prism.example.com",
      "https://staging.example.com",
    ]);
    expect(cfg.redisUrl).toContain("super-secret-redis-password");
  });
});

describe("Server configuration — redacted diagnostic dump & schema", () => {
  it("redacts all secrets and URL credentials in the diagnostic config dump", () => {
    const redisSecret = "ultra-secret-redis-pass-42";
    const aiSecret = "sk-secret-openai-token-98765";
    const webhookSecret = "hook-bearer-secret-777";

    const cfg = loadConfig({
      NODE_ENV: "production",
      REDIS_URL: "rediss://admin@redis.internal:6380",
      REDIS_PASSWORD: redisSecret,
      JWT_SECRET: VALID_PROD_SECRET,
      CORS_ORIGINS: "https://prism.example.com",
      AI_API_KEY: aiSecret,
      BUDGET_ALERT_WEBHOOK_URL: `https://hooks.example.com/alert?token=${webhookSecret}`,
    });

    const dump = getRedactedConfigDump(cfg);
    const serialized = JSON.stringify(dump);

    // None of the raw secrets may ever appear in the dump
    expect(serialized).not.toContain(VALID_PROD_SECRET);
    expect(serialized).not.toContain(redisSecret);
    expect(serialized).not.toContain(aiSecret);
    expect(serialized).not.toContain(webhookSecret);

    // Explicit redaction markers are present
    expect(dump.config.jwtSecret).toBe(REDACTED_VALUE);
    expect(dump.config.ai.apiKey).toBe(REDACTED_VALUE);
    expect(dump.config.ai.apiKeyConfigured).toBe(true);
    expect(dump.config.redisUrl).toContain(encodeURIComponent(REDACTED_VALUE));
    expect(dump.config.budget.alertWebhookUrl).toContain(
      encodeURIComponent(REDACTED_VALUE),
    );

    // Safe operational values and full schema metadata remain intact
    expect(dump.config.port).toBe(3001);
    expect(dump.config.corsOrigins).toEqual(["https://prism.example.com"]);
    expect(dump.schema).toEqual(CONFIG_SCHEMA);
    expect(dump.schema.length).toBeGreaterThan(10);
  });

  it("redactUrlCredentials preserves host and path while stripping credentials", () => {
    const redacted = redactUrlCredentials(
      "rediss://myuser:mypass@cache.example.com:6380/0?api_key=abc123&mode=tls",
    );
    expect(redacted).not.toContain("myuser");
    expect(redacted).not.toContain("mypass");
    expect(redacted).not.toContain("abc123");
    expect(redacted).toContain("cache.example.com:6380/0");
    expect(redacted).toContain("mode=tls");
  });
});
