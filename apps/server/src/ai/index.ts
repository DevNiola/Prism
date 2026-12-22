export { explainError, explainErrorStream } from "./client";
export {
  buildFallbackExplanation,
  type FallbackReason,
} from "./fallback";
export {
  aiExplanationPayloadSchema,
  AIResponseValidationError,
  sanitizeMarkdownText,
  sanitizeExplanationForClient,
  validateAIExplanationPayload,
  type AIExplanationPayload,
} from "./schema";
export type {
  AIExplanation,
  AIRequestMeta,
  BudgetStatus,
  CacheEntryType,
} from "./types";
export {
  PROMPT_VERSION,
  PROMPT_VERSION_HASH,
  SYSTEM_PROMPT,
  REPORT_DELIMITER_OPEN,
  REPORT_DELIMITER_CLOSE,
  buildUserPrompt,
  estimateTokens,
  sanitizeUserInput,
  sanitizeUntrustedValue,
  sanitizeUntrustedReport,
} from "./prompts";
