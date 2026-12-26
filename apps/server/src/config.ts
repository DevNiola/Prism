import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "dotenv";

export type Environment = Record<string, string | undefined>;

export const DEFAULT_DEV_JWT_SECRET = "prism-default-jwt-secret-session-auth";
export const REDACTED_VALUE = "[REDACTED]";

const VALID_LOG_LEVELS = ["debug", "info", "warn", "error", "fatal"] as const;
export type LogLevel = (typeof VALID_LOG_LEVELS)[number];

export interface ServerConfig {
  nodeEnv: string;
  port: number;
  redisUrl: string;
  sorobanRpcUrl: string;
  gratBinaryPath: string;
  jwtSecret: string;
  disableSessionAuth: boolean;
  corsOrigins: string[];
  gracefulShutdownTimeoutMs: number;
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
  replay: {
    /** Hard timeout for a single replay run (ms). */
    timeoutMs: number;
  };
}

export interface ConfigFieldError {
  key: string;
  message: string;
}

/**
 * Thrown at startup when one or more environment variables are invalid or
 * missing required production security settings. Collects every offending key
 * so operators can fix all misconfigurations in a single pass.
 */
export class ConfigValidationError extends Error {
  public readonly errors: ConfigFieldError[];

  constructor(errors: ConfigFieldError[]) {
    const summary = errors
      .map((e) => `  - ${e.key}: ${e.message}`)
      .join("\n");
    super(
      `Invalid server configuration (${errors.length} error${errors.length === 1 ? "" : "s"}):\n${summary}`,
    );
    this.name = "ConfigValidationError";
    this.errors = errors;
  }
}

export interface ConfigSchemaEntry {
  key: string;
  type: "string" | "integer" | "number" | "boolean" | "url" | "string[]";
  requiredInProduction: boolean;
  sensitive: boolean;
  defaultValue: string | number | boolean | string[] | null;
  description: string;
}

/** Declarative schema describing all supported server environment variables. */
export const CONFIG_SCHEMA: readonly ConfigSchemaEntry[] = [
  {
    key: "NODE_ENV",
    type: "string",
    requiredInProduction: false,
    sensitive: false,
    defaultValue: "development",
    description: "Runtime environment (development, test, production).",
  },
  {
    key: "PORT",
    type: "integer",
    requiredInProduction: false,
    sensitive: false,
    defaultValue: 3001,
    description: "HTTP server listen port (1-65535).",
  },
  {
    key: "REDIS_URL",
    type: "url",
    requiredInProduction: true,
    sensitive: true,
    defaultValue: "redis://localhost:6379",
    description: "Redis connection URL (redis:// or rediss://).",
  },
  {
    key: "REDIS_PASSWORD",
    type: "string",
    requiredInProduction: false,
    sensitive: true,
    defaultValue: "",
    description: "Optional Redis password embedded into REDIS_URL.",
  },
  {
    key: "JWT_SECRET",
    type: "string",
    requiredInProduction: true,
    sensitive: true,
    defaultValue: null,
    description:
      "HMAC-SHA256 signing secret for session tokens (min 32 chars in production; dev default rejected in production).",
  },
  {
    key: "DISABLE_SESSION_AUTH",
    type: "boolean",
    requiredInProduction: false,
    sensitive: false,
    defaultValue: false,
    description:
      "Disables session JWT verification for local development only (forbidden in production).",
  },
  {
    key: "CORS_ORIGINS",
    type: "string[]",
    requiredInProduction: true,
    sensitive: false,
    defaultValue: ["http://localhost:3000"],
    description:
      "Comma-separated list of allowed CORS origins (wildcard '*' forbidden in production).",
  },
  {
    key: "SOROBAN_RPC_URL",
    type: "url",
    requiredInProduction: false,
    sensitive: false,
    defaultValue: "https://soroban-testnet.stellar.org",
    description: "Soroban JSON-RPC endpoint URL.",
  },
  {
    key: "GRAT_BINARY",
    type: "string",
    requiredInProduction: false,
    sensitive: false,
    defaultValue: "prism",
    description: "Path or executable name for the Prism CLI replay binary.",
  },
  {
    key: "SHUTDOWN_TIMEOUT_MS",
    type: "integer",
    requiredInProduction: false,
    sensitive: false,
    defaultValue: 30_000,
    description: "Graceful shutdown drain timeout in milliseconds (>= 1000).",
  },
  {
    key: "LOG_LEVEL",
    type: "string",
    requiredInProduction: false,
    sensitive: false,
    defaultValue: "info",
    description: "Minimum log level (debug, info, warn, error, fatal).",
  },
  {
    key: "SESSION_TTL",
    type: "integer",
    requiredInProduction: false,
    sensitive: false,
    defaultValue: 3600,
    description: "Session idle TTL in Redis (seconds, >= 60).",
  },
  {
    key: "AI_API_KEY",
    type: "string",
    requiredInProduction: false,
    sensitive: true,
    defaultValue: "",
    description: "Optional OpenAI-compatible API key for AI error explanations.",
  },
  {
    key: "AI_API_BASE_URL",
    type: "url",
    requiredInProduction: false,
    sensitive: false,
    defaultValue: "https://api.openai.com/v1",
    description: "Base URL for the AI explanations provider.",
  },
  {
    key: "AI_MODEL",
    type: "string",
    requiredInProduction: false,
    sensitive: false,
    defaultValue: "gpt-4o-mini",
    description: "Model identifier used for AI explanations.",
  },
  {
    key: "AI_MAX_TOKENS_PER_REQUEST",
    type: "integer",
    requiredInProduction: false,
    sensitive: false,
    defaultValue: 2048,
    description: "Maximum completion tokens per AI explanation request.",
  },
  {
    key: "AI_TEMPERATURE",
    type: "number",
    requiredInProduction: false,
    sensitive: false,
    defaultValue: 0.2,
    description: "Sampling temperature for AI explanations (0-2).",
  },
  {
    key: "AI_TIMEOUT_MS",
    type: "integer",
    requiredInProduction: false,
    sensitive: false,
    defaultValue: 30_000,
    description: "HTTP timeout for AI provider requests (ms).",
  },
  {
    key: "AI_HOURLY_TOKEN_LIMIT",
    type: "integer",
    requiredInProduction: false,
    sensitive: false,
    defaultValue: 100_000,
    description: "Global hourly AI token budget.",
  },
  {
    key: "AI_DAILY_TOKEN_LIMIT",
    type: "integer",
    requiredInProduction: false,
    sensitive: false,
    defaultValue: 1_000_000,
    description: "Global daily AI token budget.",
  },
  {
    key: "AI_MAX_CONCURRENT",
    type: "integer",
    requiredInProduction: false,
    sensitive: false,
    defaultValue: 5,
    description: "Maximum concurrent in-flight AI requests.",
  },
  {
    key: "BUDGET_CPU_WARNING_THRESHOLD_PERCENT",
    type: "number",
    requiredInProduction: false,
    sensitive: false,
    defaultValue: 80,
    description: "CPU resource warning threshold percentage (1-100).",
  },
  {
    key: "BUDGET_MEMORY_WARNING_THRESHOLD_PERCENT",
    type: "number",
    requiredInProduction: false,
    sensitive: false,
    defaultValue: 80,
    description: "Memory resource warning threshold percentage (1-100).",
  },
  {
    key: "BUDGET_ALERT_WEBHOOK_URL",
    type: "url",
    requiredInProduction: false,
    sensitive: true,
    defaultValue: "",
    description: "Optional webhook URL for resource budget alerts.",
  },
  {
    key: "AI_PER_KEY_HOURLY_TOKEN_LIMIT",
    type: "integer",
    requiredInProduction: false,
    sensitive: false,
    defaultValue: 20_000,
    description: "Per-API-key hourly AI token limit.",
  },
  {
    key: "AI_PER_KEY_DAILY_TOKEN_LIMIT",
    type: "integer",
    requiredInProduction: false,
    sensitive: false,
    defaultValue: 200_000,
    description: "Per-API-key daily AI token limit.",
  },
  {
    key: "CACHE_DECODE_TTL",
    type: "integer",
    requiredInProduction: false,
    sensitive: false,
    defaultValue: 300,
    description: "Cache TTL for decode/explain entries (seconds).",
  },
  {
    key: "CACHE_PROFILE_TTL",
    type: "integer",
    requiredInProduction: false,
    sensitive: false,
    defaultValue: 3600,
    description: "Cache TTL for resource profile entries (seconds).",
  },
  {
    key: "DEDUP_WINDOW_MS",
    type: "integer",
    requiredInProduction: false,
    sensitive: false,
    defaultValue: 10_000,
    description: "Request deduplication window (milliseconds).",
  },
  {
    key: "RATE_LIMIT_REPLAY",
    type: "integer",
    requiredInProduction: false,
    sensitive: false,
    defaultValue: 5,
    description: "Maximum replay requests per IP per rate-limit window.",
  },
  {
    key: "RATE_LIMIT_DEFAULT",
    type: "integer",
    requiredInProduction: false,
    sensitive: false,
    defaultValue: 30,
    description: "Default maximum requests per IP per rate-limit window.",
  },
  {
    key: "RATE_LIMIT_WINDOW_SEC",
    type: "integer",
    requiredInProduction: false,
    sensitive: false,
    defaultValue: 60,
    description: "Rate-limit sliding window duration (seconds).",
  },
  {
    key: "REPLAY_TIMEOUT_MS",
    type: "integer",
    requiredInProduction: false,
    sensitive: false,
    defaultValue: 30_000,
    description: "Hard timeout for a single replay execution (ms).",
  },
] as const;

// ---------------------------------------------------------------------------
// Environment file loader
// ---------------------------------------------------------------------------

export function loadEnvironment(): Environment {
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

// ---------------------------------------------------------------------------
// Accumulating validators
// ---------------------------------------------------------------------------

function parseString(env: Environment, name: string, fallback: string): string {
  const value = env[name]?.trim();
  return value || fallback;
}

function parseNumber(
  env: Environment,
  errors: ConfigFieldError[],
  name: string,
  fallback: number,
  options: { integer?: boolean; min: number; max?: number },
): number {
  const rawValue = env[name];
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
    const range =
      options.max === undefined
        ? `at least ${options.min}`
        : `between ${options.min} and ${options.max}`;
    const type = options.integer ? "an integer" : "a number";
    errors.push({
      key: name,
      message: `expected ${type} ${range}, got "${rawValue}"`,
    });
    return fallback;
  }

  return value;
}

function parseBoolean(
  env: Environment,
  errors: ConfigFieldError[],
  name: string,
  fallback: boolean,
): boolean {
  const rawValue = env[name];
  if (rawValue === undefined || rawValue.trim() === "") {
    return fallback;
  }
  const normalized = rawValue.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  errors.push({
    key: name,
    message: `expected a boolean ("true" or "false"), got "${rawValue}"`,
  });
  return fallback;
}

function parseUrl(
  errors: ConfigFieldError[],
  name: string,
  value: string,
  protocols: string[],
  fallback: string,
): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    errors.push({
      key: name,
      message: `expected a valid URL, got "${value}"`,
    });
    return fallback;
  }

  if (!protocols.includes(url.protocol)) {
    errors.push({
      key: name,
      message: `protocol must be ${protocols.join(" or ")}`,
    });
    return fallback;
  }

  return value;
}

function parseRedisUrl(
  env: Environment,
  errors: ConfigFieldError[],
  isProduction: boolean,
): string {
  const rawBase = env.REDIS_URL?.trim();
  const fallback = "redis://localhost:6379";

  let baseUrl: string;
  if (!rawBase) {
    if (isProduction) {
      errors.push({
        key: "REDIS_URL",
        message: "required in production",
      });
      return fallback;
    }
    baseUrl = fallback;
  } else {
    baseUrl = parseUrl(
      errors,
      "REDIS_URL",
      rawBase,
      ["redis:", "rediss:"],
      fallback,
    );
  }

  const password = env.REDIS_PASSWORD?.trim();
  if (!password) {
    return baseUrl;
  }

  try {
    const parsed = new URL(baseUrl);
    parsed.password = encodeURIComponent(password);
    return parsed.toString();
  } catch {
    return baseUrl;
  }
}

function parseCorsOrigins(
  env: Environment,
  errors: ConfigFieldError[],
  isProduction: boolean,
): string[] {
  const raw = env.CORS_ORIGINS?.trim();
  if (!raw) {
    if (isProduction) {
      errors.push({
        key: "CORS_ORIGINS",
        message:
          "required in production (comma-separated list of explicit http/https origins)",
      });
      return [];
    }
    return ["http://localhost:3000"];
  }

  const origins = raw
    .split(",")
    .map((o) => o.trim())
    .filter((o) => o.length > 0);

  if (origins.length === 0) {
    errors.push({
      key: "CORS_ORIGINS",
      message: "must contain at least one origin",
    });
    return [];
  }

  for (const origin of origins) {
    if (origin === "*") {
      if (isProduction) {
        errors.push({
          key: "CORS_ORIGINS",
          message: 'wildcard "*" is forbidden in production',
        });
      }
      continue;
    }

    try {
      const parsed = new URL(origin);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        errors.push({
          key: "CORS_ORIGINS",
          message: `origin "${origin}" must use http: or https:`,
        });
      }
    } catch {
      errors.push({
        key: "CORS_ORIGINS",
        message: `invalid origin URL "${origin}"`,
      });
    }
  }

  return origins;
}

// ---------------------------------------------------------------------------
// Main typed config loader — validates every env var & fails fast
// ---------------------------------------------------------------------------

/**
 * Parses and validates all server environment variables.
 * Accumulates EVERY invalid or missing setting and throws a single
 * `ConfigValidationError` listing all offending keys.
 */
export function loadConfig(env: Environment = loadEnvironment()): ServerConfig {
  const errors: ConfigFieldError[] = [];
  const nodeEnv = parseString(env, "NODE_ENV", "development");
  const isProduction = nodeEnv === "production";

  const port = parseNumber(env, errors, "PORT", 3001, {
    integer: true,
    min: 1,
    max: 65535,
  });

  const redisUrl = parseRedisUrl(env, errors, isProduction);

  const rawRpcUrl = parseString(
    env,
    "SOROBAN_RPC_URL",
    "https://soroban-testnet.stellar.org",
  );
  const sorobanRpcUrl = parseUrl(
    errors,
    "SOROBAN_RPC_URL",
    rawRpcUrl,
    ["http:", "https:"],
    "https://soroban-testnet.stellar.org",
  );

  const gratBinaryPath = parseString(env, "GRAT_BINARY", "prism");

  // Security settings (strictly enforced in production)
  const rawJwtSecret = env.JWT_SECRET?.trim() ?? "";
  let jwtSecret = rawJwtSecret || DEFAULT_DEV_JWT_SECRET;
  if (isProduction) {
    if (!rawJwtSecret) {
      errors.push({
        key: "JWT_SECRET",
        message: "required in production",
      });
    } else if (rawJwtSecret === DEFAULT_DEV_JWT_SECRET) {
      errors.push({
        key: "JWT_SECRET",
        message: "must not use the insecure development default in production",
      });
    } else if (rawJwtSecret.length < 32) {
      errors.push({
        key: "JWT_SECRET",
        message: "must be at least 32 characters in production",
      });
    }
    jwtSecret = rawJwtSecret;
  }

  const disableSessionAuth = parseBoolean(
    env,
    errors,
    "DISABLE_SESSION_AUTH",
    false,
  );
  if (isProduction && disableSessionAuth) {
    errors.push({
      key: "DISABLE_SESSION_AUTH",
      message: "cannot be enabled in production",
    });
  }

  const corsOrigins = parseCorsOrigins(env, errors, isProduction);

  const gracefulShutdownTimeoutMs = parseNumber(
    env,
    errors,
    "SHUTDOWN_TIMEOUT_MS",
    30_000,
    { integer: true, min: 1000 },
  );

  const logLevel = parseString(env, "LOG_LEVEL", "info").toLowerCase();
  if (!(VALID_LOG_LEVELS as readonly string[]).includes(logLevel)) {
    errors.push({
      key: "LOG_LEVEL",
      message: `expected one of ${VALID_LOG_LEVELS.join(", ")}, got "${env.LOG_LEVEL}"`,
    });
  }

  const sessionTtl = parseNumber(env, errors, "SESSION_TTL", 3600, {
    integer: true,
    min: 60,
  });

  const aiApiBaseRaw = parseString(
    env,
    "AI_API_BASE_URL",
    "https://api.openai.com/v1",
  );
  const aiApiBaseUrl = parseUrl(
    errors,
    "AI_API_BASE_URL",
    aiApiBaseRaw,
    ["http:", "https:"],
    "https://api.openai.com/v1",
  );

  const aiTimeoutMs = parseNumber(env, errors, "AI_TIMEOUT_MS", 30_000, {
    integer: true,
    min: 1,
  });

  const rawWebhook = env.BUDGET_ALERT_WEBHOOK_URL?.trim() || "";
  const alertWebhookUrl = rawWebhook
    ? parseUrl(
        errors,
        "BUDGET_ALERT_WEBHOOK_URL",
        rawWebhook,
        ["http:", "https:"],
        "",
      )
    : "";

  const replayTimeoutMs = parseNumber(
    env,
    errors,
    "REPLAY_TIMEOUT_MS",
    aiTimeoutMs,
    { integer: true, min: 1 },
  );

  const cfg: ServerConfig = {
    nodeEnv,
    port,
    redisUrl,
    sorobanRpcUrl,
    gratBinaryPath,
    jwtSecret,
    disableSessionAuth,
    corsOrigins,
    gracefulShutdownTimeoutMs,
    logLevel,
    sessionTtl,
    ai: {
      apiKey: env.AI_API_KEY?.trim() || "",
      apiBaseUrl: aiApiBaseUrl,
      model: parseString(env, "AI_MODEL", "gpt-4o-mini"),
      maxTokensPerRequest: parseNumber(
        env,
        errors,
        "AI_MAX_TOKENS_PER_REQUEST",
        2048,
        { integer: true, min: 1 },
      ),
      temperature: parseNumber(env, errors, "AI_TEMPERATURE", 0.2, {
        min: 0,
        max: 2,
      }),
      timeoutMs: aiTimeoutMs,
    },
    budget: {
      hourlyTokenLimit: parseNumber(
        env,
        errors,
        "AI_HOURLY_TOKEN_LIMIT",
        100_000,
        { integer: true, min: 1 },
      ),
      dailyTokenLimit: parseNumber(
        env,
        errors,
        "AI_DAILY_TOKEN_LIMIT",
        1_000_000,
        { integer: true, min: 1 },
      ),
      maxConcurrentRequests: parseNumber(
        env,
        errors,
        "AI_MAX_CONCURRENT",
        5,
        { integer: true, min: 1 },
      ),
      cpuWarningThresholdPercent: parseNumber(
        env,
        errors,
        "BUDGET_CPU_WARNING_THRESHOLD_PERCENT",
        80,
        { min: 1, max: 100 },
      ),
      memoryWarningThresholdPercent: parseNumber(
        env,
        errors,
        "BUDGET_MEMORY_WARNING_THRESHOLD_PERCENT",
        80,
        { min: 1, max: 100 },
      ),
      alertWebhookUrl,
      perKeyHourlyTokenLimit: parseNumber(
        env,
        errors,
        "AI_PER_KEY_HOURLY_TOKEN_LIMIT",
        20_000,
        { integer: true, min: 1 },
      ),
      perKeyDailyTokenLimit: parseNumber(
        env,
        errors,
        "AI_PER_KEY_DAILY_TOKEN_LIMIT",
        200_000,
        { integer: true, min: 1 },
      ),
    },
    cache: {
      decodeTtl: parseNumber(env, errors, "CACHE_DECODE_TTL", 300, {
        integer: true,
        min: 1,
      }),
      profileTtl: parseNumber(env, errors, "CACHE_PROFILE_TTL", 3_600, {
        integer: true,
        min: 1,
      }),
      dedupWindowMs: parseNumber(env, errors, "DEDUP_WINDOW_MS", 10_000, {
        integer: true,
        min: 1,
      }),
    },
    rateLimit: {
      replayLimit: parseNumber(env, errors, "RATE_LIMIT_REPLAY", 5, {
        integer: true,
        min: 1,
      }),
      defaultLimit: parseNumber(env, errors, "RATE_LIMIT_DEFAULT", 30, {
        integer: true,
        min: 1,
      }),
      windowSec: parseNumber(env, errors, "RATE_LIMIT_WINDOW_SEC", 60, {
        integer: true,
        min: 1,
      }),
    },
    replay: {
      timeoutMs: replayTimeoutMs,
    },
  };

  if (errors.length > 0) {
    throw new ConfigValidationError(errors);
  }

  return cfg;
}

// ---------------------------------------------------------------------------
// Redacted diagnostic config dump
// ---------------------------------------------------------------------------

/** Replaces username/password and query token parameters in a URL with [REDACTED]. */
export function redactUrlCredentials(rawUrl: string): string {
  if (!rawUrl) return "";
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username) {
      parsed.username = REDACTED_VALUE;
    }
    if (parsed.password) {
      parsed.password = REDACTED_VALUE;
    }
    for (const [param] of parsed.searchParams.entries()) {
      if (/(token|secret|key|password|auth)/i.test(param)) {
        parsed.searchParams.set(param, REDACTED_VALUE);
      }
    }
    return parsed.toString();
  } catch {
    return REDACTED_VALUE;
  }
}

export interface RedactedConfigDump {
  environment: string;
  generatedAt: string;
  config: Omit<ServerConfig, "jwtSecret" | "redisUrl" | "ai" | "budget"> & {
    redisUrl: string;
    jwtSecret: string;
    ai: Omit<ServerConfig["ai"], "apiKey"> & {
      apiKey: string;
      apiKeyConfigured: boolean;
    };
    budget: Omit<ServerConfig["budget"], "alertWebhookUrl"> & {
      alertWebhookUrl: string;
    };
  };
  schema: readonly ConfigSchemaEntry[];
}

/**
 * Returns a support-safe diagnostic dump of the active server configuration
 * and schema metadata with all secrets and embedded URL credentials redacted.
 */
export function getRedactedConfigDump(
  cfg: ServerConfig = config,
): RedactedConfigDump {
  return {
    environment: cfg.nodeEnv,
    generatedAt: new Date().toISOString(),
    config: {
      nodeEnv: cfg.nodeEnv,
      port: cfg.port,
      redisUrl: redactUrlCredentials(cfg.redisUrl),
      sorobanRpcUrl: redactUrlCredentials(cfg.sorobanRpcUrl),
      gratBinaryPath: cfg.gratBinaryPath,
      jwtSecret: cfg.jwtSecret ? REDACTED_VALUE : "",
      disableSessionAuth: cfg.disableSessionAuth,
      corsOrigins: [...cfg.corsOrigins],
      gracefulShutdownTimeoutMs: cfg.gracefulShutdownTimeoutMs,
      logLevel: cfg.logLevel,
      sessionTtl: cfg.sessionTtl,
      ai: {
        apiKey: cfg.ai.apiKey ? REDACTED_VALUE : "",
        apiKeyConfigured: cfg.ai.apiKey.length > 0,
        apiBaseUrl: redactUrlCredentials(cfg.ai.apiBaseUrl),
        model: cfg.ai.model,
        maxTokensPerRequest: cfg.ai.maxTokensPerRequest,
        temperature: cfg.ai.temperature,
        timeoutMs: cfg.ai.timeoutMs,
      },
      budget: {
        hourlyTokenLimit: cfg.budget.hourlyTokenLimit,
        dailyTokenLimit: cfg.budget.dailyTokenLimit,
        maxConcurrentRequests: cfg.budget.maxConcurrentRequests,
        cpuWarningThresholdPercent: cfg.budget.cpuWarningThresholdPercent,
        memoryWarningThresholdPercent: cfg.budget.memoryWarningThresholdPercent,
        alertWebhookUrl: cfg.budget.alertWebhookUrl
          ? redactUrlCredentials(cfg.budget.alertWebhookUrl)
          : "",
        perKeyHourlyTokenLimit: cfg.budget.perKeyHourlyTokenLimit,
        perKeyDailyTokenLimit: cfg.budget.perKeyDailyTokenLimit,
      },
      cache: { ...cfg.cache },
      rateLimit: { ...cfg.rateLimit },
      replay: { ...cfg.replay },
    },
    schema: CONFIG_SCHEMA,
  };
}

export const config: ServerConfig = loadConfig();

/**
 * Fail-fast runtime assertion invoked on server boot to guarantee the active
 * config satisfies core and production security invariants.
 */
export function assertValidConfig(cfg: ServerConfig): void {
  const errors: ConfigFieldError[] = [];

  if (!Number.isInteger(cfg.port) || cfg.port < 1 || cfg.port > 65535) {
    errors.push({ key: "PORT", message: `invalid port: ${cfg.port}` });
  }
  if (!cfg.redisUrl) {
    errors.push({ key: "REDIS_URL", message: "missing redisUrl" });
  }

  if (cfg.nodeEnv === "production") {
    if (
      !cfg.jwtSecret ||
      cfg.jwtSecret === DEFAULT_DEV_JWT_SECRET ||
      cfg.jwtSecret.length < 32
    ) {
      errors.push({
        key: "JWT_SECRET",
        message: "production requires a non-default JWT_SECRET (>= 32 chars)",
      });
    }
    if (cfg.disableSessionAuth) {
      errors.push({
        key: "DISABLE_SESSION_AUTH",
        message: "cannot be true in production",
      });
    }
    if (
      !Array.isArray(cfg.corsOrigins) ||
      cfg.corsOrigins.length === 0 ||
      cfg.corsOrigins.includes("*")
    ) {
      errors.push({
        key: "CORS_ORIGINS",
        message: "production requires explicit non-wildcard CORS_ORIGINS",
      });
    }
  }

  if (errors.length > 0) {
    throw new ConfigValidationError(errors);
  }
}

// ---------------------------------------------------------------------------
// CLI support: `tsx src/config.ts --validate` / `--dump-config`
// ---------------------------------------------------------------------------

const isDirectExecution =
  typeof process !== "undefined" &&
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isDirectExecution) {
  const args = new Set(process.argv.slice(2));
  if (args.has("--dump-config")) {
    assertValidConfig(config);
    process.stdout.write(
      `${JSON.stringify(getRedactedConfigDump(config), null, 2)}\n`,
    );
  } else if (args.has("--validate")) {
    assertValidConfig(config);
    process.stdout.write(
      `Configuration valid for environment "${config.nodeEnv}".\n`,
    );
  }
}
