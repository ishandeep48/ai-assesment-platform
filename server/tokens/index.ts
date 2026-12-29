import type { LlmSettings } from '../../shared/types.js';
import {
  callOpenAIRich,
  callAnthropicRich,
  type ChatMessage,
  type LlmResult,
} from '../llm/providers.js';
import { TOKEN_BUDGET_CONFIG, inputBudgetFor, outputBudgetFor, type OperationId } from './config.js';
import { fitMessages } from './context.js';
import { recordUsage, type TokenUsage } from './usage.js';

export interface BudgetedCallOptions {
  operation: OperationId;
  settings: LlmSettings;
  messages: ChatMessage[];
  /** JSON mode (question generation) vs plain text (assistant). */
  jsonMode?: boolean;
  /** Message indices that must never be removed (system prompt, problem statement, current message + code). */
  pinnedIndices?: Iterable<number>;
  /** Override the output ceiling (defaults to the operation's output budget). */
  outputTokensOverride?: number;
  /** Optional external cancellation signal, passed through to the provider fetch. */
  signal?: AbortSignal;
}

export interface BudgetedResult {
  text: string;
  usage: TokenUsage;
  truncated: boolean;
  reduced: boolean;
  summarised: boolean;
  /** Provider stop reason ("length"/"max_tokens" when truncated); null when absent. */
  finishReason: string | null;
}

/**
 * The single enforcement point for token budgets.
 *
 * 1. INPUT: estimate the tokens of the whole message list (system + history +
 *    user message + code + context) and reduce it to fit the operation's input
 *    budget — never touching pinned messages, summarising (not deleting) the
 *    older tail of the conversation.
 * 2. OUTPUT: send the operation's output ceiling as the provider's max_tokens
 *    parameter (capped by the user's global max-tokens setting).
 * 3. TRACK: record estimated + actual usage, duration, and whether context was
 *    reduced / the response truncated.
 *
 * Errors (unreachable / http / timeout / budget) propagate as LlmError, exactly
 * as a direct provider call would.
 */
export async function budgetedChat(opts: BudgetedCallOptions): Promise<BudgetedResult> {
  const { operation, settings, messages } = opts;
  const jsonMode = opts.jsonMode ?? true;
  const inputBudget = inputBudgetFor(operation);
  const outputBudget = opts.outputTokensOverride ?? outputBudgetFor(operation);

  // ---- 1. input token management ----
  // Always estimate; reduction only kicks in when over budget and there is
  // reducible (non-pinned) content. Single-shot calls pass every index as
  // pinned, so they are estimated but never truncated.
  const fit = fitMessages(messages, {
    inputBudget,
    safetyMargin: TOKEN_BUDGET_CONFIG.safetyMarginTokens,
    pinnedIndices: opts.pinnedIndices ?? [0],
    maxHistoryMessages: TOKEN_BUDGET_CONFIG.maxHistoryMessages,
  });
  const fitted = fit.messages;
  if (fit.couldNotFit) {
    console.warn(
      `[tokens] ${operation}: input still ~${fit.estimatedInputTokens} tokens after reduction ` +
        `(budget ${inputBudget}); retaining essential content only.`,
    );
  }

  // ---- 2. output token management ----
  // The operation budget is the ceiling; the user's global max-tokens setting can
  // lower it further. Both are respected so we never exceed either.
  const callSettings: LlmSettings = {
    ...settings,
    maxTokens: Math.min(outputBudget, settings.maxTokens),
  };
  const call = settings.provider === 'anthropic' ? callAnthropicRich : callOpenAIRich;

  // ---- 3. call + usage tracking ----
  const t0 = Date.now();
  const result: LlmResult = await call(callSettings, fitted, jsonMode, opts.signal);
  const durationMs = Date.now() - t0;

  const usage: TokenUsage = {
    operation,
    model: settings.model,
    estimatedInputTokens: fit.estimatedInputTokens,
    actualInputTokens: result.usage?.inputTokens ?? null,
    actualOutputTokens: result.usage?.outputTokens ?? null,
    durationMs,
    reduced: fit.reduced,
    summarised: fit.summarised,
    truncated: result.truncated,
  };
  recordUsage(usage);

  return {
    text: result.text,
    usage,
    truncated: result.truncated,
    reduced: fit.reduced,
    summarised: fit.summarised,
    finishReason: result.finishReason,
  };
}

export { TOKEN_BUDGET_CONFIG, inputBudgetFor, outputBudgetFor } from './config.js';
export type { OperationId, OperationBudget } from './config.js';
export type { TokenUsage } from './usage.js';
export { estimateTokens, estimateMessages, digestMessages, fitMessages } from './context.js';