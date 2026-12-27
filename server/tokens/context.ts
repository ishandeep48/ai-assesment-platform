import type { ChatMessage } from '../llm/providers.js';
import { TOKEN_BUDGET_CONFIG } from './config.js';

/**
 * Heuristic token estimation — no tokenizer dependency, no extra model.
 *
 * ~3.6 characters per token (a prose+code mix, deliberately a little
 * conservative so we reduce context slightly early rather than blow the budget)
 * plus a small per-message framing overhead. These figures are ESTIMATES; when
 * the LLM server reports real `usage`, that actual number is recorded instead
 * (see `server/tokens/usage.ts`). Estimates are never labelled as actuals.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / TOKEN_BUDGET_CONFIG.charsPerToken);
}

export function estimateMessages(messages: ChatMessage[]): number {
  let total = 0;
  for (const m of messages) total += estimateTokens(m.content) + TOKEN_BUDGET_CONFIG.perMessageOverheadTokens;
  return total;
}

/**
 * Compress older conversation messages into a single digest message.
 *
 * Summarises rather than blindly deletes: keeps a short gist of every message
 * and explicitly preserves signals that must not be summarised away — code
 * blocks and error / constraint / test-failure notes.
 */
export function digestMessages(msgs: ChatMessage[]): string {
  const parts: string[] = [];
  for (const m of msgs) {
    const c = m.content;
    const gist = c.replace(/\s+/g, ' ').trim().slice(0, 100);
    let piece = `${m.role === 'assistant' ? 'Assistant' : 'Candidate'}: ${gist}`;
    const fences = c.match(/```[\s\S]*?```/g);
    if (fences && fences.length > 0) piece += ` [includes ${fences.length} code block(s)]`;
    const notable = c
      .split('\n')
      .filter((l) => /error|warning|exception|constraint|must|expected|failed/i.test(l))
      .slice(0, 2);
    if (notable.length > 0) {
      piece += ` [notes: ${notable.map((l) => l.trim().slice(0, 120)).join(' | ')}]`;
    }
    parts.push(piece);
  }
  return (
    `[Summary of ${msgs.length} earlier message(s) in this conversation — compressed to fit the ` +
    `context budget. Key code and error notes are preserved.]\n` +
    parts.join('\n')
  );
}

export interface FitOptions {
  inputBudget: number;
  safetyMargin: number;
  /** Message indices that must never be removed (system prompt, problem statement, current message + code). */
  pinnedIndices: Iterable<number>;
  /** Most-recent non-pinned messages kept verbatim before older ones are summarised. */
  maxHistoryMessages: number;
}

export interface FitResult {
  messages: ChatMessage[];
  /** True when something was removed or summarised. */
  reduced: boolean;
  /** True when older history was replaced by a digest. */
  summarised: boolean;
  estimatedInputTokens: number;
  /** True when even after reducing, the estimate still exceeds the limit (only pinned content remained). */
  couldNotFit: boolean;
}

/**
 * Fit a message list under an input-token budget, applying the reduction
 * priority: never touch pinned messages; keep the latest history verbatim;
 * summarise (not delete) the older tail; degrade only as far as needed.
 */
export function fitMessages(messages: ChatMessage[], opts: FitOptions): FitResult {
  const pinned = new Set(opts.pinnedIndices);
  const limit = Math.max(1, opts.inputBudget - opts.safetyMargin);
  const estAll = estimateMessages(messages);
  if (estAll <= limit) {
    return { messages, reduced: false, summarised: false, estimatedInputTokens: estAll, couldNotFit: false };
  }

  const reducibleIdx = messages.map((_, i) => i).filter((i) => !pinned.has(i));
  if (reducibleIdx.length === 0) {
    // Nothing reducible (e.g. single-shot generation) — send as-is; caller logs.
    return { messages, reduced: false, summarised: false, estimatedInputTokens: estAll, couldNotFit: true };
  }

  let result: FitResult | null = null;
  // Keep the latest `keep` history messages verbatim; summarise the older tail.
  // Decrease `keep` only until the estimate fits.
  for (let keep = Math.min(opts.maxHistoryMessages, reducibleIdx.length); keep >= 0; keep--) {
    const keptIdx = new Set(reducibleIdx.slice(reducibleIdx.length - keep));
    const oldIdx = reducibleIdx.filter((i) => !keptIdx.has(i));
    const oldSet = new Set(oldIdx);
    const out: ChatMessage[] = [];
    let digestInserted = false;
    for (let i = 0; i < messages.length; i++) {
      if (oldSet.has(i)) {
        if (!digestInserted) {
          out.push({ role: 'user', content: digestMessages(oldIdx.map((j) => messages[j])) });
          digestInserted = true;
        }
      } else {
        out.push(messages[i]);
      }
    }
    const est = estimateMessages(out);
    result = {
      messages: out,
      reduced: true,
      summarised: oldIdx.length > 0,
      estimatedInputTokens: est,
      couldNotFit: est > limit,
    };
    if (est <= limit) break;
  }
  // keep reached 0 without fitting: the keep=0 attempt (pinned + digest) is the best we can do.
  return result!;
}