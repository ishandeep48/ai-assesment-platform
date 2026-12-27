import type { OperationId } from './config.js';

/**
 * Per-request token-usage record.
 *
 * `estimatedInputTokens` is our pre-flight heuristic. `actualInputTokens` /
 * `actualOutputTokens` come from the server's `usage` field when it reports
 * them, and stay `null` otherwise — an estimate is never presented as an actual.
 */
export interface TokenUsage {
  operation: OperationId;
  model: string;
  estimatedInputTokens: number;
  actualInputTokens: number | null;
  actualOutputTokens: number | null;
  durationMs: number;
  /** Context was reduced to fit the input budget. */
  reduced: boolean;
  /** Older conversation history was summarised into a digest. */
  summarised: boolean;
  /** The response hit the output ceiling (finish_reason = length / max_tokens). */
  truncated: boolean;
}

/** Structured server-side log for every budgeted request. */
export function recordUsage(usage: TokenUsage): void {
  const inTok =
    usage.actualInputTokens != null
      ? `${usage.actualInputTokens} actual`
      : `${usage.estimatedInputTokens} est`;
  const outTok = usage.actualOutputTokens != null ? String(usage.actualOutputTokens) : 'n/a';
  console.info(
    `[tokens] ${usage.operation} model=${usage.model || 'default'} in=${inTok} out=${outTok} ` +
      `duration=${usage.durationMs}ms reduced=${usage.reduced} summarised=${usage.summarised} ` +
      `truncated=${usage.truncated}`,
  );
}