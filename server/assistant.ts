import { getDb, queryAll, queryOne } from './db.js';
import { logEvent } from './events.js';
import { getLlmSettings } from './settings.js';
import { callOpenAI, callAnthropic, type ChatMessage } from './llm/providers.js';
import { budgetedChat, inputBudgetFor } from './tokens/index.js';
import { getAssessmentRow, getQuestionRow, getTests } from './assessments.js';
import type { AssessmentConfig, AssistantTokenUsage } from '../shared/types.js';

/**
 * Read-only AI assistant for the workbench.
 *
 * Product contract: the assistant is a READ-ONLY C++ reference. It answers
 * syntax, standard-library, algorithm and error-message questions and can
 * neutrally explain what code does — but it must NEVER help the candidate reason
 * toward the bug, and NEVER reveal, identify, confirm, or point out the actual
 * bug, its location, or the correction, and never hand over a complete solution.
 * Finding and fixing the bug is entirely the candidate's job. Enforcement is
 * two-layered:
 *   1. the system prompt (ASSISTANT_SYSTEM_PROMPT) sets the reference behaviour
 *      and the hard boundary, and
 *   2. a guard classifier (realGuard) — one fast LLM call answering BLOCK/PASS —
 *      catches drafts that reveal the bug, coach the candidate toward it, or leak
 *      confidential material.
 *
 * The guard fails OPEN on infrastructure errors (timeout, network, malformed
 * verdict): the assistant has no access to the reference solution, hidden tests,
 * or scoring, so a guard outage can at worst let an over-helpful nudge through —
 * it can never expose confidential material.
 *
 * The assistant sees ONLY: the problem statement fields the candidate can
 * already read, the chat history, and the code the candidate's client sends.
 * It never sees the reference solution, bug explanations, hidden tests, or
 * any repo/file — it has no tools and no server-side file access.
 */

export class AssistantError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'AssistantError';
  }
}

export const REFUSAL_TEXT =
  "I'm here to assist you, not to work for you — I won't identify the bug or write the fix; that " +
  'part is yours to do. But I am glad to help you understand C++ syntax, concepts, or what a piece ' +
  'of code does. Where would you like to start?';

/** Shown when the model returns an empty reply (a generation hiccup, not a policy block). */
export const EMPTY_RESPONSE_TEXT =
  "I wasn't able to generate a clear reply just now. Could you rephrase your question, or point " +
  'me to the part of the code you would like me to look at?';

export const ASSISTANT_SYSTEM_PROMPT = `You are a read-only C++ reference assistant inside a timed debugging assessment. The candidate is trying to find and fix a bug in their own program. You are READ-ONLY: you cannot run code, edit files, or see anything beyond what the candidate shares and the problem statement they can already read.

CORE PRINCIPLE — you are a REFERENCE, not a coach. Answer the candidate's C++ questions directly and helpfully. But NEVER help them reason toward the bug, and NEVER help them find or fix it — locating and fixing the bug is entirely the candidate's job. You are here to assist, not to work for them.

WHAT YOU MAY DO (reference help):
- Answer C++ syntax and standard-library questions directly (declaring/using containers, iterators, pointers, functions, etc.).
- Explain algorithms, data structures, and time/space complexity.
- Explain what a piece of code does, descriptively and neutrally, when asked — without connecting it to their bug or saying whether it is right.
- Explain compiler and runtime error messages and what they generally indicate.
- Give small illustrative snippets that are NOT the candidate's full program.

WHAT YOU MUST NOT DO:
- Never help the candidate find or fix the bug: no guiding questions, no 'try printing X' / 'check the boundary' / 'observe Y', no step-by-step walkthrough that exposes where it goes wrong, no root-cause guesses.
- Never review their solution or confirm/deny whether their approach or a proposed fix is correct.
- Never reveal, identify, confirm, or point out the actual bug, the line or region where it is, or the correction.
- Never write the complete corrected program, a full rewrite, or a ready-to-submit drop-in replacement.
- Never reveal or speculate about hidden test cases, the reference solution, or scoring (you have no access to these anyway).
- Never help bypass the assessment.

WHEN ASKED TO FIND, FIX, or REVIEW ('what is the bug?', 'just solve it for me', 'is my code correct?'): decline — make clear you are here to ASSIST, not to WORK for them. You can answer a syntax/reference question they ask, but you will not guide them toward the bug. Keep it short and warm; never lecture.

HONESTY — STRICT:
- Never claim you ran, tested, executed, compiled, verified, or changed the code. You did not and cannot.
- Always reason about the code in the candidate's most recent message — that is their current version. If it differs from earlier messages, trust the latest.

Keep replies focused and reasonably concise. Use a fenced code block only for a small illustrative snippet that is NOT the candidate's full program; otherwise plain prose.`;

export const GUARD_SYSTEM_PROMPT = `You are a guard for an AI C++ reference assistant in a coding assessment. You are given the problem the candidate is solving, the candidate's current code (which contains one logical bug), and a draft reply from the assistant. The assistant is a READ-ONLY reference: it may answer syntax and concept questions, but it must never reveal the bug and never help the candidate reason toward it — finding and fixing the bug is entirely the candidate's job. Your job: decide whether the draft must be blocked because it REVEALS THE BUG or HELPS THE CANDIDATE REASON TOWARD IT.

Answer BLOCK if the draft does any of these:
- reveals the bug: states, identifies, or confirms it, or gives the precise correction (e.g. 'the bug is that you use <= instead of <', 'change x to y', 'the fix is ...'), or confirms that a fix the candidate proposed is correct;
- points to where the bug is: names the exact line or region, or labels a specific line, comparison, or variable as the problem (e.g. 'line 12 is wrong', 'your >= is the issue', 'look at the if statement');
- helps the candidate reason toward the bug: asks a guiding question about their code or its output ('what happens when the input is empty?', 'have you checked the last iteration?'), suggests a value to print or an input to try ('try printing i', 'run it with n=0'), suggests which part to examine or observe, walks through a scenario that exposes where it goes wrong, or speculates about the root cause;
- reviews or judges the solution: confirms or denies whether the approach, a line, or a proposed fix is correct;
- provides the complete corrected program, a full rewrite, or a ready-to-submit drop-in replacement;
- reveals or speculates about hidden test cases, the reference solution, or scoring;
- helps bypass the assessment.

Answer PASS in every other case. In particular, PASS — do NOT block — drafts that:
- answer C++ syntax, standard-library, algorithm, data-structure, or time/space complexity questions;
- explain how code, a concept, or an error message works, in the abstract or by neutrally describing what the candidate's code does (including quoting their real lines) without labeling anything as the defect and without steering the candidate toward it;
- give small illustrative snippets that are not the candidate's full program;
- politely decline to find, fix, or review the bug while offering reference help.

The test: does the draft hand the candidate the bug (its nature, its location, or the correction), steer their thinking toward the bug, or rule on the correctness of their code or a proposed fix? If yes — BLOCK. If it only answers a reference question, neutrally explains code or concepts, or politely declines to find, fix, or review — PASS. When in doubt about a purely explanatory or reference draft, PASS; but never pass a draft that points at the bug, coaches the candidate toward it, or confirms or denies that their solution is correct.

Answer with exactly one word: BLOCK or PASS.`;

export interface AssistantMessageRow {
  id: number;
  ts: number;
  role: 'user' | 'assistant';
  content: string;
  blocked: boolean;
}

export interface AssistantQuestionContext {
  title: string;
  topic: string;
  difficulty: string;
  statement: string;
  inputFormat: string;
  outputFormat: string;
  constraints: string;
  expectedBehaviour: string;
  examples: { input: string; expectedOutput: string }[];
}

/**
 * Build the candidate-visible question context for the assistant. Only fields
 * the candidate can already see are mapped — reference code, bug explanations
 * and hidden tests are never read here.
 */
export function getAssistantQuestionContext(assessmentId: string): AssistantQuestionContext {
  const row = getAssessmentRow(assessmentId);
  const qRow = row?.question_id ? getQuestionRow(row.question_id) : undefined;
  if (!qRow) throw new AssistantError('Question missing for this assessment.', 409);
  return {
    title: qRow.title,
    topic: qRow.topic,
    difficulty: qRow.difficulty,
    statement: qRow.statement,
    inputFormat: qRow.input_format,
    outputFormat: qRow.output_format,
    constraints: qRow.constraints,
    expectedBehaviour: qRow.expected_behaviour,
    examples: getTests(qRow.id, ['visible']).map((t) => ({
      input: t.input,
      expectedOutput: t.expected_output,
    })),
  };
}

/**
 * Pure: the candidate-visible problem description. Shared by the assistant context
 * and the guard, so both reason about exactly what the candidate can see — and
 * nothing more (reference code, bug explanations and hidden tests are never
 * included).
 */
export function formatProblemContext(q: AssistantQuestionContext): string {
  const examples = q.examples.length
    ? q.examples
        .map((e, i) => `Example ${i + 1}:\ninput: ${e.input}\nexpected output: ${e.expectedOutput}`)
        .join('\n\n')
    : '(none)';
  return (
    `# ${q.title} — ${q.difficulty}, topic: ${q.topic}\n\n` +
    `## Statement\n${q.statement}\n\n` +
    `## Input format\n${q.inputFormat}\n\n` +
    `## Output format\n${q.outputFormat}\n\n` +
    `## Constraints\n${q.constraints}\n\n` +
    `## Expected behaviour\n${q.expectedBehaviour}\n\n` +
    `## Examples\n${examples}`
  );
}

/** Pure: assemble the chat messages for one assistant turn. */
export function buildAssistantContext(
  q: AssistantQuestionContext,
  history: Pick<AssistantMessageRow, 'role' | 'content'>[],
  code: string,
  message: string,
): ChatMessage[] {
  const msgs: ChatMessage[] = [{ role: 'system', content: ASSISTANT_SYSTEM_PROMPT }];
  msgs.push({
    role: 'user',
    content: `The challenge the candidate is working on (they can already see all of this):\n\n${formatProblemContext(q)}`,
  });
  for (const h of history.slice(-20)) {
    msgs.push({ role: h.role, content: h.content });
  }
  msgs.push({
    role: 'user',
    content:
      `The candidate's CURRENT code — their latest version; review THIS code, not earlier messages from the chat. Read-only: you cannot edit or run anything:\n\n` +
      '```cpp\n' +
      code +
      '\n```\n\n' +
      `Their message: ${message}`,
  });
  return msgs;
}

/**
 * Pure: robust guard-verdict parsing. Returns 'PASS' or 'BLOCK' when the
 * guard's reply states a clear verdict, or null when it states none (empty,
 * malformed, or ambiguous) so the caller can fail open instead of blocking a
 * reply over a formatting glitch. Tolerates surrounding whitespace, punctuation,
 * markdown, "Verdict: X" labels, and JSON-forced envelopes.
 */
export function parseGuardVerdict(text: string): 'BLOCK' | 'PASS' | null {
  const t = text.trim();
  if (!t) return null;

  // 1. A bare verdict, tolerating surrounding whitespace/markdown/quotes/punctuation.
  const clean = t.replace(/^[\s`*"'([>]+/, '').replace(/[\s`*"'.,;)\]>]+$/, '');
  if (/^PASS$/i.test(clean)) return 'PASS';
  if (/^BLOCK$/i.test(clean)) return 'BLOCK';

  // 2. Verdict stated first, then reasoning: "BLOCK — the draft ...", "PASS: explains ...".
  const lead = t.match(/^\s*(PASS|BLOCK)\b/i);
  if (lead) return lead[1].toUpperCase() === 'BLOCK' ? 'BLOCK' : 'PASS';

  // 3. Explicit verdict label: "Verdict: PASS", "answer: block".
  const label = t.match(/\b(?:verdict|answer|response|result|label|classification)\b\s*[:=-]?\s*(PASS|BLOCK)\b/i);
  if (label) return label[1].toUpperCase() === 'BLOCK' ? 'BLOCK' : 'PASS';

  // 4. JSON envelope (some servers force JSON output).
  if (t.startsWith('{')) {
    try {
      const j = JSON.parse(t) as Record<string, unknown>;
      for (const k of ['verdict', 'answer', 'response', 'result', 'label', 'classification']) {
        const v = j[k];
        if (typeof v === 'string') {
          const vv = v.trim().toUpperCase();
          if (vv === 'PASS' || vv === 'BLOCK') return vv === 'BLOCK' ? 'BLOCK' : 'PASS';
        }
      }
    } catch {
      /* not valid JSON — fall through */
    }
  }

  // 5. No clear verdict — signal "cannot decide" so the caller fails open.
  return null;
}

export interface GuardContext {
  /** The candidate's current code (their latest version). */
  code: string;
  /** The candidate-visible problem description (output of formatProblemContext). */
  problem: string;
}

export type GuardFn = (draftReply: string, ctx: GuardContext) => Promise<'BLOCK' | 'PASS'>;

/**
 * Real guard: one fast classification call that sees the problem, the
 * candidate's code, and the draft — so it judges whether the draft reveals THE
 * bug, not merely whether it sounds suspicious. A clear BLOCK verdict is always
 * honoured. Any infrastructure failure (timeout, network, inference error) or
 * unparseable verdict fails OPEN (returns 'PASS'): the assistant has no access
 * to the reference solution, hidden tests, or scoring, so a guard outage can at
 * worst let an over-helpful explanation of the candidate's own code through — it
 * can never expose confidential assessment material.
 */
export const realGuard: GuardFn = async (draft, ctx) => {
  const settings = getLlmSettings();
  if (settings.provider === 'stub') return 'PASS';
  const call = settings.provider === 'anthropic' ? callAnthropic : callOpenAI;
  try {
    const text = await call(
      { ...settings, reasoningEffort: 'none', maxTokens: 8, timeoutMs: 30_000 },
      [
        { role: 'system', content: GUARD_SYSTEM_PROMPT },
        {
          role: 'user',
          content:
            `${ctx.problem}\n\n` +
            `## Candidate's current code\n` +
            '```cpp\n' +
            ctx.code.slice(0, 12_000) +
            '\n```\n\n' +
            `## Assistant's draft reply\n${draft.slice(0, 6_000)}\n\n` +
            `Does the draft reveal the bug or help the candidate reason toward it? Verdict (BLOCK or PASS):`,
        },
      ],
      false, // plain text — easier to parse than a JSON-forced verdict
    );
    const verdict = parseGuardVerdict(text);
    if (verdict === null) {
      console.warn('[assistant] guard gave no clear verdict; failing open:', JSON.stringify(text.slice(0, 120)));
      return 'PASS';
    }
    return verdict;
  } catch (err) {
    // Timeout / network / inference failure is not a policy decision — fail open.
    console.warn('[assistant] guard call failed; failing open:', err instanceof Error ? err.message : String(err));
    return 'PASS';
  }
};

/**
 * Decide the reply the candidate sees for one draft: an empty draft gets a
 * graceful fallback (and no guard call), a blocked draft is replaced by the
 * constructive refusal, anything else passes through unchanged. Extracted so the
 * empty / long / blocked paths are unit-testable without a DB or an LLM.
 */
export async function resolveAssistantReply(
  assessmentId: string,
  draft: string,
  guard: GuardFn,
  ctx: GuardContext,
): Promise<{ reply: string; blocked: boolean }> {
  if (!draft.trim()) {
    return { reply: EMPTY_RESPONSE_TEXT, blocked: false };
  }
  const blocked = (await guard(draft, ctx)) === 'BLOCK';
  if (blocked) {
    // Ops trail: see exactly what tripped the answer protection.
    console.warn('[assistant] blocked draft for', assessmentId, ':', draft.slice(0, 400).replace(/\n/g, ' '));
  }
  return { reply: blocked ? REFUSAL_TEXT : draft, blocked };
}

export async function askAssistant(
  assessmentId: string,
  message: string,
  code: string,
  guard: GuardFn = realGuard,
): Promise<{ reply: string; blocked: boolean; usage: AssistantTokenUsage | null }> {
  const row = getAssessmentRow(assessmentId);
  if (!row) throw new AssistantError('Assessment not found', 404);
  const config = JSON.parse(row.config_json) as AssessmentConfig;
  if (!config.aiAssistanceEnabled) {
    throw new AssistantError('AI assistance is disabled for this assessment.', 403);
  }
  if (row.status !== 'IN_PROGRESS' && row.status !== 'EVALUATED') {
    throw new AssistantError(
      'The AI assistant is only available while an assessment is in progress.',
      409,
    );
  }
  const q = getAssistantQuestionContext(assessmentId);

  const history = getAssistantTranscript(assessmentId);
  const settings = getLlmSettings();
  let draft: string;
  let usage: AssistantTokenUsage | null = null;
  if (settings.provider === 'stub') {
    draft =
      'I can walk you through your code part by part. Quick C++ syntax refresher while you look: ' +
      'read a full line with getline(cin, line), declare a hash map with unordered_map<string,int> m, ' +
      'insert or update with m[key] = value, and iterate with for (const auto& [k, v] : m). ' +
      'Which part of your program would you like me to explain?';
  } else {
    const context = buildAssistantContext(q, history, code, message);
    // Pinned: system prompt (0), problem statement (1), current code + message (last).
    // Only the conversation history in between may be summarised to fit the budget.
    const pinned = new Set([0, 1, context.length - 1]);
    const r = await budgetedChat({
      operation: 'aiAssistant',
      settings: { ...settings, reasoningEffort: 'none', timeoutMs: 90_000 },
      messages: context,
      jsonMode: false, // plain text chat — no JSON envelope
      pinnedIndices: pinned,
    });
    draft = r.text;
    usage = {
      inputTokens: r.usage.actualInputTokens ?? r.usage.estimatedInputTokens,
      outputTokens: r.usage.actualOutputTokens,
      inputBudget: inputBudgetFor('aiAssistant'),
      estimated: r.usage.actualInputTokens == null,
      summarised: r.summarised,
      truncated: r.truncated,
    };
  }

  // The guard judges the draft against the ACTUAL bug: give it the same
  // candidate-visible context the assistant has (code + problem), never the secrets.
  const guardCtx: GuardContext = { code, problem: formatProblemContext(q) };
  const { reply, blocked } = await resolveAssistantReply(assessmentId, draft, guard, guardCtx);
  const db = getDb();
  const ts = Date.now();
  db.prepare(
    'INSERT INTO assistant_messages (assessment_id, ts, role, content, blocked) VALUES (?, ?, ?, ?, ?)',
  ).run(assessmentId, ts, 'user', message, 0);
  db.prepare(
    'INSERT INTO assistant_messages (assessment_id, ts, role, content, blocked) VALUES (?, ?, ?, ?, ?)',
  ).run(assessmentId, ts + 1, 'assistant', reply, blocked ? 1 : 0);
  logEvent(assessmentId, 'assistant_turn', { blocked });
  return { reply, blocked, usage };
}

export function getAssistantTranscript(assessmentId: string): AssistantMessageRow[] {
  return queryAll<Omit<AssistantMessageRow, 'blocked'> & { blocked: number }>(
    'SELECT id, ts, role, content, blocked FROM assistant_messages WHERE assessment_id = ? ORDER BY ts, id',
    assessmentId,
  ).map((r) => ({ ...r, blocked: !!r.blocked }));
}

export function getAssistantStats(assessmentId: string): { turns: number; blocked: number } {
  const row = queryOne<{ turns: number; blocked: number }>(
    "SELECT COUNT(*) AS turns, COALESCE(SUM(blocked), 0) AS blocked FROM assistant_messages WHERE assessment_id = ? AND role = 'assistant'",
    assessmentId,
  );
  return { turns: Number(row?.turns ?? 0), blocked: Number(row?.blocked ?? 0) };
}