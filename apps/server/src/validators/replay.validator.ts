import { validateHexHash, validateNetwork, checkDepth, ValidatorError, MAX_OBJECT_DEPTH } from "./schemas";

// ---------------------------------------------------------------------------
// Replay request shape
// ---------------------------------------------------------------------------
export interface ReplayRequest {
  txHash: string;
  network: string;
  options?: {
    verbosity?: "minimal" | "standard" | "verbose";
    timeout?: number;
  };
}

export function validateReplayRequest(body: unknown): ReplayRequest {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new ValidatorError([{ field: "body", message: "must be a JSON object", code: "INVALID_TYPE" }]);
  }

  // Check nesting depth before traversal
  checkDepth(body, MAX_OBJECT_DEPTH);

  const b = body as Record<string, unknown>;

  const txHash = validateHexHash(b.txHash, "txHash");
  const network = validateNetwork(b.network, "network");

  let options: ReplayRequest["options"];

  if (b.options !== undefined) {
    if (typeof b.options !== "object" || b.options === null || Array.isArray(b.options)) {
      throw new ValidatorError([{ field: "options", message: "must be an object", code: "INVALID_TYPE" }]);
    }
    const opts = b.options as Record<string, unknown>;

    if (opts.verbosity !== undefined) {
      const allowed = ["minimal", "standard", "verbose"] as const;
      if (!allowed.includes(opts.verbosity as typeof allowed[number])) {
        throw new ValidatorError([
          { field: "options.verbosity", message: "must be one of: minimal, standard, verbose", code: "INVALID_VALUE" },
        ]);
      }
    }

    if (opts.timeout !== undefined) {
      if (
        typeof opts.timeout !== "number" ||
        !Number.isFinite(opts.timeout) ||
        opts.timeout <= 0 ||
        opts.timeout > 300_000
      ) {
        throw new ValidatorError([
          { field: "options.timeout", message: "must be a positive finite number not exceeding 300000ms", code: "INVALID_VALUE" },
        ]);
      }
    }

    type ReplayOptions = NonNullable<ReplayRequest["options"]>;
    options = {
      verbosity: opts.verbosity as ReplayOptions["verbosity"],
      timeout: opts.timeout as number | undefined,
    };
  }

  return { txHash, network, options };
}
