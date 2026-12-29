/**
 * Centralised token-budget configuration.
 *
 * This is the single place to tune token limits — application logic reads these
 * values and never hard-codes them, so budgets can change without touching any
 * API handler (see `server/tokens/index.ts` for the enforcement point).
 *
 * Counting is a documented heuristic (no tokenizer dependency, no extra model):
 * ~3.6 characters per token plus a small per-message framing overhead. When the
 * LLM server reports real `usage`, that actual figure is what gets recorded —
 * estimates are never labelled as actuals.
 */

/** The LLM operations that go through budget enforcement. */
export type OperationId = 'aiAssistant' | 'questionGeneration';

export interface OperationBudget {
  /** Input budget: system prompt + history + user message + code + context. */
  inputTokens: number;
  /** Output ceiling sent as the provider's max_tokens parameter. */
  outputTokens: number;
}

/**
 * Per-operation budgets.
 *
 * NOTE — `questionGeneration.outputTokens` was 32,768 while "large" hidden
 * tests were inlined as literal element strings: a 100k-element input alone
 * serialised to ~15-30k output tokens, and a runaway generation could burn
 * minutes at that ceiling before truncation was detected. Large tests are now
 * generator-backed (shared/generators.ts) and inline literals are capped at
 * 2,000 chars, so a complete question JSON is compact: 8,192 is a tight,
 * realistic ceiling with headroom for the reference solution and ten small
 * tests. Truncation beyond it is detected and answered with a targeted
 * size-budget correction, not a blind retry.
 */
export const OPERATION_BUDGETS: Record<OperationId, OperationBudget> = {
  aiAssistant: { inputTokens: 9_000, outputTokens: 2_500 },
  questionGeneration: { inputTokens: 4_000, outputTokens: 8_192 },
};

/** Fallback input budget for an operation with no specific entry. */
export const DEFAULT_INPUT_TOKENS = 6_000;

export const TOKEN_BUDGET_CONFIG = {
  /** Fallback input budget when an operation has no explicit entry. */
  defaultInputTokens: DEFAULT_INPUT_TOKENS,
  /** Per-operation input/output budgets. */
  operationBudgets: OPERATION_BUDGETS,

  // --- conversation-history management -------------------------------------
  /** Most-recent history messages kept verbatim (matches the assistant's cap). */
  maxHistoryMessages: 20,
  /** Once history exceeds this count, the older tail is summarised, not dropped. */
  summariseAboveMessages: 12,
  /** Safety margin kept below the input budget so we never sit exactly on it. */
  safetyMarginTokens: 256,

  // --- heuristic token estimation ------------------------------------------
  /** ~characters per token (prose+code mix). Conservative-ish on purpose. */
  charsPerToken: 3.6,
  /** Per-message framing overhead (role + separators), in tokens. */
  perMessageOverheadTokens: 4,
} as const;

/** Look up the input budget for an operation. */
export function inputBudgetFor(operation: OperationId): number {
  return OPERATION_BUDGETS[operation]?.inputTokens ?? DEFAULT_INPUT_TOKENS;
}

/** Look up the output ceiling for an operation. */
export function outputBudgetFor(operation: OperationId): number {
  return OPERATION_BUDGETS[operation]?.outputTokens ?? DEFAULT_INPUT_TOKENS;
}