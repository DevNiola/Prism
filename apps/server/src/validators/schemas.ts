// ---------------------------------------------------------------------------
// Shared constants
// ---------------------------------------------------------------------------
export const MAX_BODY_BYTES = 1_048_576; // 1 MiB
export const MAX_HASH_LENGTH = 128;
export const MAX_STRING_LENGTH = 256;
export const MAX_NETWORK_LENGTH = 64;
export const MAX_ARRAY_DEPTH = 10;
export const MAX_OBJECT_DEPTH = 10;

// ---------------------------------------------------------------------------
// Structured validation error
// ---------------------------------------------------------------------------
export interface ValidationError {
  field: string;
  message: string;
  code: string;
}

export class ValidatorError extends Error {
  public readonly errors: ValidationError[];
  public readonly statusCode: number;

  constructor(errors: ValidationError[], statusCode = 400) {
    super(errors.map((e) => `${e.field}: ${e.message}`).join("; "));
    this.name = "ValidatorError";
    this.errors = errors;
    this.statusCode = statusCode;
  }
}

// ---------------------------------------------------------------------------
// Primitive validators
// ---------------------------------------------------------------------------

export function validateHexHash(value: unknown, field = "txHash"): string {
  if (typeof value !== "string") {
    throw new ValidatorError([{ field, message: "must be a string", code: "INVALID_TYPE" }]);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new ValidatorError([{ field, message: "must not be empty", code: "EMPTY_VALUE" }]);
  }
  if (trimmed.length > MAX_HASH_LENGTH) {
    throw new ValidatorError([{ field, message: `must be at most ${MAX_HASH_LENGTH} characters`, code: "TOO_LONG" }]);
  }
  // Allow optional 0x prefix, then hex chars
  if (!/^(0x)?[0-9a-fA-F]{1,128}$/.test(trimmed)) {
    throw new ValidatorError([{ field, message: "must be a valid hex hash", code: "INVALID_FORMAT" }]);
  }
  return trimmed;
}

export function validateNetwork(value: unknown, field = "network"): string {
  if (typeof value !== "string") {
    throw new ValidatorError([{ field, message: "must be a string", code: "INVALID_TYPE" }]);
  }
  const trimmed = value.trim().toLowerCase();
  if (trimmed.length === 0) {
    throw new ValidatorError([{ field, message: "must not be empty", code: "EMPTY_VALUE" }]);
  }
  if (trimmed.length > MAX_NETWORK_LENGTH) {
    throw new ValidatorError([{ field, message: `must be at most ${MAX_NETWORK_LENGTH} characters`, code: "TOO_LONG" }]);
  }
  // Only allow safe alphanumeric and dash/underscore
  if (!/^[a-z0-9_-]+$/.test(trimmed)) {
    throw new ValidatorError([{ field, message: "must contain only alphanumeric characters, dashes, or underscores", code: "INVALID_FORMAT" }]);
  }
  return trimmed;
}

export function validateString(
  value: unknown,
  field: string,
  maxLength = MAX_STRING_LENGTH,
): string {
  if (typeof value !== "string") {
    throw new ValidatorError([{ field, message: "must be a string", code: "INVALID_TYPE" }]);
  }
  if (value.length > maxLength) {
    throw new ValidatorError([{ field, message: `must be at most ${maxLength} characters`, code: "TOO_LONG" }]);
  }
  return value;
}

// ---------------------------------------------------------------------------
// Depth checker — prevents deeply nested JSON from causing stack overflows
// ---------------------------------------------------------------------------
export function checkDepth(value: unknown, maxDepth: number, current = 0): void {
  if (current > maxDepth) {
    throw new ValidatorError([
      { field: "body", message: `JSON nesting exceeds maximum depth of ${maxDepth}`, code: "DEPTH_EXCEEDED" },
    ]);
  }
  if (Array.isArray(value)) {
    for (const item of value) checkDepth(item, maxDepth, current + 1);
  } else if (value !== null && typeof value === "object") {
    for (const v of Object.values(value as Record<string, unknown>)) {
      checkDepth(v, maxDepth, current + 1);
    }
  }
}
