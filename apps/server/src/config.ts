import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "dotenv";

type Environment = Record<string, string | undefined>;
type ServerConfig = {
  port: number;
  redisUrl: string;
  sorobanRpcUrl: string;
  gratBinaryPath: string;
  logLevel: string;
  /** How long (seconds) a session key survives in Redis without activity. */
  sessionTtl: number;
  /** HMAC secret used to sign session JWTs. */
  jwtSecret: string;
  /** Development escape hatch that disables session JWT verification. */
  disableSessionAuth: boolean;
  /** Graceful shutdown deadline (ms) for draining in-flight work. */
  gracefulShutdownTimeoutMs: number;
  ai: {
    apiKey: string;
    apiBaseUrl: string;
    model: string;
    maxTokensPerRequest: number;
    temperature: number;
    timeoutMs: number;
  };
  budget: {
    hourlyTokenLimit: number;
    dailyTokenLimit: number;
    maxConcurrentRequests: number;
    cpuWarningThresholdPercent: number;
    memoryWarningThresholdPercent: number;
    alertWebhookUrl: string;
    perKeyHourlyTokenLimit: number;
    perKeyDailyTokenLimit: number;
  };
  cache: {
    decodeTtl: number;
    profileTtl: number;
    dedupWindowMs: number;
  };
  rateLimit: {
    replayLimit: number;
    defaultLimit: number;
    windowSec: number;
  };
  /** Replay worker tuning. */
  replay: {
    /** Hard timeout for a single replay run (ms). */
    timeoutMs: number;
  };
  /** Report rendering (Markdown now, headless PDF follow-up stage). */
  reportPdf: {
    /** Optional headless renderer endpoint (Gotenberg-style HTML→PDF). */
    rendererUrl: string;
    /** Renderer request timeout (ms). */
    timeoutMs: number;
    /** TTL (seconds) for cached rendered markdown documents. */
    cacheTtl: number;
  };
};

function loadEnvironment(): Environment {
  const nodeEnv = process.env.NODE_ENV || "development";
  const fileEnvironment: Environment = {};

  for (const filename of [".env", ".env.local", `.env.${nodeEnv}`]) {
    const filepath = resolve(process.cwd(), filename);
    if (existsSync(filepath)) {
      Object.assign(fileEnvironment, parse(readFileSync(filepath)));
    }
  }

  return { ...fileEnvironment, ...process.env };
}

const environment = loadEnvironment();

function requiredString(name: string): string {
  const value = environment[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable ${name}`);
  }
  return value;
}

function stringValue(name: string, fallback: string): string {
  const value = environment[name]?.trim();
  return value || fallback;
}

function numberValue(
  name: string,
  fallback: number,
  options: { integer?: boolean; min: number; max?: number },
): number {
  const rawValue = environment[name];
  if (rawValue === undefined || rawValue.trim() === "") {
    return fallback;
  }

  const value = Number(rawValue);
  const valid =
    Number.isFinite(value) &&
    value >= options.min &&
    (options.max === undefined || value <= options.max) &&
    (!options.integer || Number.isInteger(value));

  if (!valid) {
    const range = options.max === undefined ? `at least ${options.min}` : `between ${options.min} and ${options.max}`;
    const type = options.integer ? "an integer" : "a number";
    throw new Error(`Invalid ${name}: expected ${type} ${range}, got "${rawValue}"`);
  }

  return value;
}

function validateUrl(name: string, value: string, protocols: string[]): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Invalid ${name}: expected a valid URL, got "${value}"`);
  }

  if (!protocols.includes(url.protocol)) {
    throw new Error(`Invalid ${name}: protocol must be ${protocols.join(" or ")}`);
  }

  return value;
}

function urlValue(name: string, fallback: string, protocols: string[]): string {
  return validateUrl(name, stringValue(name, fallback), protocols);
}

/**
 * Build the Redis connection URL.
 *
 * REDIS_URL is the base URL (no credentials).  If REDIS_PASSWORD is also
 * set, its value is embedded into the URL as the password component so that
 * all Redis clients (ioredis, BullMQ) authenticate automatically.
 */
function buildRedisUrl(): string {
  const baseUrl = isProduction
    ? validateUrl("REDIS_URL", requiredString("REDIS_URL"), ["redis:", "rediss:"])
    : urlValue("REDIS_URL", "redis://localhost:6379", ["redis:", "rediss:"]);

  const password = environment.REDIS_PASSWORD?.trim();
  if (!password) {
    return baseUrl;
  }

  const parsed = new URL(baseUrl);
  parsed.password = encodeURIComponent(password);
  return parsed.toString();
}

const isProduction = environment.NODE_ENV === "production";

export const config: ServerConfig = {
  port: numberValue("PORT", 3001, { integer: true, min: 1, max: 65535 }),
  redisUrl: buildRedisUrl(),
  sorobanRpcUrl: urlValue(
    "SOROBAN_RPC_URL",
    "https://soroban-testnet.stellar.org",
    ["http:", "https:"],
  ),
  gratBinaryPath: stringValue("GRAT_BINARY", "prism"),
  jwtSecret: stringValue("JWT_SECRET", "prism-default-jwt-secret-session-auth"),
  disableSessionAuth: environment.DISABLE_SESSION_AUTH === "true",
  gracefulShutdownTimeoutMs: numberValue("SHUTDOWN_TIMEOUT_MS", 30_000, { integer: true, min: 1000 }),

  ai: {
    apiKey: environment.AI_API_KEY?.trim() || "",
    apiBaseUrl: urlValue("AI_API_BASE_URL", "https://api.openai.com/v1", ["http:", "https:"]),
    model: stringValue("AI_MODEL", "gpt-4o-mini"),
    maxTokensPerRequest: numberValue("AI_MAX_TOKENS_PER_REQUEST", 2048, {
      integer: true,
      min: 1,
    }),
    temperature: numberValue("AI_TEMPERATURE", 0.2, { min: 0, max: 2 }),
    timeoutMs: numberValue("AI_TIMEOUT_MS", 30_000, { integer: true, min: 1 }),
  },

  budget: {
    hourlyTokenLimit: numberValue("AI_HOURLY_TOKEN_LIMIT", 100_000, {
      integer: true,
      min: 1,
    }),
    dailyTokenLimit: numberValue("AI_DAILY_TOKEN_LIMIT", 1_000_000, {
      integer: true,
      min: 1,
    }),
    maxConcurrentRequests: numberValue("AI_MAX_CONCURRENT", 5, {
      integer: true,
      min: 1,
    }),
    cpuWarningThresholdPercent: numberValue(
      "BUDGET_CPU_WARNING_THRESHOLD_PERCENT",
      80,
      { min: 1, max: 100 },
    ),
    memoryWarningThresholdPercent: numberValue(
      "BUDGET_MEMORY_WARNING_THRESHOLD_PERCENT",
      80,
      { min: 1, max: 100 },
    ),
    alertWebhookUrl: environment.BUDGET_ALERT_WEBHOOK_URL?.trim()
      ? validateUrl(
          "BUDGET_ALERT_WEBHOOK_URL",
          environment.BUDGET_ALERT_WEBHOOK_URL.trim(),
          ["http:", "https:"],
        )
      : "",
    perKeyHourlyTokenLimit: numberValue("AI_PER_KEY_HOURLY_TOKEN_LIMIT", 20_000, {
      integer: true,
      min: 1,
    }),
    perKeyDailyTokenLimit: numberValue("AI_PER_KEY_DAILY_TOKEN_LIMIT", 200_000, {
      integer: true,
      min: 1,
    }),
  },

  logLevel: stringValue("LOG_LEVEL", "info"),
  sessionTtl: numberValue("SESSION_TTL", 3600, { integer: true, min: 60 }),
  cache: {
    decodeTtl: numberValue("CACHE_DECODE_TTL", 300, { integer: true, min: 1 }),
    profileTtl: numberValue("CACHE_PROFILE_TTL", 3_600, { integer: true, min: 1 }),
    dedupWindowMs: numberValue("DEDUP_WINDOW_MS", 10_000, { integer: true, min: 1 }),
  },
  rateLimit: {
    replayLimit: numberValue("RATE_LIMIT_REPLAY", 5, { integer: true, min: 1 }),
    defaultLimit: numberValue("RATE_LIMIT_DEFAULT", 30, { integer: true, min: 1 }),
    windowSec: numberValue("RATE_LIMIT_WINDOW_SEC", 60, { integer: true, min: 1 }),
  },

  // Replay worker
  replay: {
    /**
     * Hard timeout for a single replay run (ms).  Aligned with AI_TIMEOUT_MS
     * so the replay and its subsequent AI explanation share the same deadline.
     * Override independently with REPLAY_TIMEOUT_MS.
     */
    timeoutMs:
      Number(process.env.REPLAY_TIMEOUT_MS) ||
      Number(process.env.AI_TIMEOUT_MS) ||
      30_000,
  },

  // Report rendering
  reportPdf: {
    rendererUrl: stringValue("REPORT_PDF_RENDERER_URL", ""),
    timeoutMs: numberValue("REPORT_PDF_TIMEOUT_MS", 30_000, {
      integer: true,
      min: 1,
    }),
    cacheTtl: numberValue("REPORT_RENDER_CACHE_TTL", config_cache_decode_ttl(), {
      integer: true,
      min: 1,
    }),
  },
};

/** Decode cache TTL resolved lazily to avoid an initialization cycle. */
function config_cache_decode_ttl(): number {
  return numberValue("CACHE_DECODE_TTL", 300, { integer: true, min: 1 });
}

export function assertValidConfig(cfg: ServerConfig): void {
  if (!cfg.port || cfg.port < 1 || cfg.port > 65535) {
    throw new Error(`Invalid port: ${cfg.port}`);
  }
  if (!cfg.redisUrl) {
    throw new Error("Missing redisUrl");
  }
}
