import { ZodError } from 'zod';
import {
  generatedQuestionSchema,
  blueprintSchema,
  type GeneratedQuestionRaw,
  type QuestionBlueprint,
} from '../../shared/schemas.js';
import type { AssessmentConfig, GenerationProgress, LlmSettings } from '../../shared/types.js';
import { getLlmSettings } from '../settings.js';
import { buildMessages, buildIdeationMessages, ALL_TOPICS } from './prompt.js';
import { extractJson, LlmError, type ChatMessage } from './providers.js';
import { budgetedChat, type BudgetedResult } from '../tokens/index.js';
import { stubQuestion } from './stub.js';
import { MAX_INLINE_TEST_CHARS } from '../../shared/generators.js';

export class GenerationError extends Error {
  constructor(
    message: string,
    readonly details: string[],
  ) {
    super(message);
    this.name = 'GenerationError';
  }
}

export interface GenerationOutcome {
  raw: GeneratedQuestionRaw;
  provider: string;
  /** Fix-loop iterations used (1 = succeeded first try). */
  attempts: number;
  /** The Stage-1 concept Stage 2 realized (null for the stub). */
  blueprint: QuestionBlueprint | null;
}

/** Merges a progress patch and persists it (provided by the caller). */
export type ProgressReport = (patch: Partial<GenerationProgress>) => void;

const MAX_ATTEMPTS = 3; // fix-loop iterations (stage 2 -> stage 3)
const IDEATION_ATTEMPTS = 2; // blueprint retries
// Truncation gets ONE targeted size-budget correction, then fails fast: blindly
// re-running the error-feedback loop on a bloated prompt burns minutes per retry.
const MAX_TRUNCATION_CORRECTIONS = 1;

/** Ops-trail telemetry: one structured line per stage/attempt (see the task of
 *  measuring where generation time and tokens actually go). */
function logTelemetry(entry: Record<string, unknown>): void {
  console.info('[generation-telemetry]', JSON.stringify(entry));
}

function stageTelemetry(
  stage: string,
  attempt: number,
  r: BudgetedResult | null,
  messages: ChatMessage[],
  detail?: string,
): void {
  logTelemetry({
    stage,
    attempt,
    finish_reason: r?.finishReason ?? null,
    prompt_tokens: r?.usage.actualInputTokens ?? null,
    completion_tokens: r?.usage.actualOutputTokens ?? null,
    estimated_prompt_tokens: r?.usage.estimatedInputTokens ?? null,
    duration_ms: r?.usage.durationMs ?? null,
    max_input_chars: messages.reduce((m, msg) => Math.max(m, msg.content.length), 0),
    truncated: r?.truncated ?? null,
    ...(detail ? { detail } : {}),
  });
}

/** The targeted correction sent after a truncation: shrink the size budget, don't repeat. */
function testSizeBudgetCorrection(): string {
  return (
    'Your previous response was cut off mid-JSON at the output token ceiling. Do NOT repeat it — ' +
    `shrink the test-size budget instead: every literal "input" must stay under ${MAX_INLINE_TEST_CHARS} ` +
    'characters, and any test with tens of thousands of elements MUST carry a "generator" spec ' +
    '({"gen":"repeat","line":...,"count":N} / {"gen":"seq","from":A,"to":B} / ' +
    '{"gen":"random","seed":S,"count":N,"min":A,"max":B}) instead of a literal input; the harness ' +
    'expands it deterministically. Keep the statement and code complete but concise, and return ONE ' +
    'complete JSON object with no markdown fences or commentary.'
  );
}

export function pickTopic(config: AssessmentConfig): string {
  if (config.topic && config.topic !== 'mixed') return config.topic;
  return ALL_TOPICS[Math.floor(Math.random() * ALL_TOPICS.length)];
}

function nonRetryable(e: unknown): e is LlmError {
  return (
    e instanceof LlmError &&
    (e.kind === 'config' ||
      e.kind === 'unreachable' ||
      e.kind === 'http' ||
      e.kind === 'budget' ||
      e.kind === 'cancelled')
  );
}

function schemaIssue(e: unknown, text: string): string {
  let issue: string;
  if (e instanceof ZodError) {
    issue = e.issues.slice(0, 8).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
  } else if (e instanceof LlmError) {
    issue = e.message;
  } else {
    issue = e instanceof Error ? e.message : String(e);
  }
  if (text.length > 30000) {
    issue +=
      ' — your response contained runaway repetition; produce a CONCISE, complete JSON object and stop.';
  }
  return issue;
}

/**
 * Three-stage question generation:
 *
 *   Stage 1 — IDEATION   one LLM call designs the question's CONCEPT (a small
 *                         blueprint: idea, intended approach). No code/tests.
 *   Stage 2 — GENERATION a second LLM call realizes that blueprint as the full
 *                         question JSON (reference solution, tests, …).
 *   Stage 3 — VALIDATION the caller's sandbox `validate` runs. On failure the
 *                         error is fed back and Stage 2 re-runs (blueprint kept),
 *                         up to MAX_ATTEMPTS iterations.
 *
 * `report` is invoked at every transition so the frontend can show live
 * per-stage progress. Non-retryable conditions abort immediately.
 */
export async function generateQuestion(
  config: AssessmentConfig,
  recentTitles: string[],
  validate: (raw: GeneratedQuestionRaw) => Promise<void>,
  report: ProgressReport,
  signal?: AbortSignal,
  userId?: string,
): Promise<GenerationOutcome> {
  // A user-initiated cancel aborts the in-flight LLM request and stops the
  // pipeline between stages so no further calls are made.
  const throwIfAborted = () => {
    if (signal?.aborted) throw new GenerationError('Generation cancelled.', []);
  };
  throwIfAborted();
  const settings = getLlmSettings(userId);
  // Stage-1 ideation may think: the user picks the level in Settings (any
  // reasoning_effort string their server accepts; blank = off). Stage 2 is the
  // strict-JSON writer and ALWAYS runs with reasoning off — on think-by-default
  // servers hidden thinking there consumes the whole output ceiling
  // (reasoning_tokens == max_tokens, empty content). Reasoning-capable servers
  // honour reasoning_effort:"none" (probed).
  const ideationSettings: LlmSettings = {
    ...settings,
    reasoningEffort: settings.reasoningEffort.trim() || 'none',
  };
  const stage2Settings: LlmSettings = { ...settings, reasoningEffort: 'none' };
  const topic = pickTopic(config);

  // ---- stub: deterministic fixture, still walks the stage states ----
  if (settings.provider === 'stub') {
    const raw = stubQuestion(config.difficulty, config.type);
    report({ phase: 'ideation', ideation: 'running' });
    const blueprint: QuestionBlueprint = {
      title: raw.title,
      topic,
      problem_idea: 'offline stub fixture',
      intended_approach: 'stub',
      ...(config.type === 'debugging'
        ? { bug_nature: raw.bug_explanations?.[0]?.description ?? 'a logical bug' }
        : {}),
      difficulty: config.difficulty,
    };
    report({ phase: 'generating', ideation: 'done', generating: 'running' });
    report({ phase: 'validating', generating: 'done', validating: 'running' });
    await validate(raw);
    report({ phase: 'done', validating: 'done' });
    return { raw, provider: 'stub', attempts: 1, blueprint };
  }

  const startedAt = Date.now();

  // ================= Stage 1 — ideation =================
  report({ phase: 'ideation', ideation: 'running', generating: 'pending', validating: 'pending', attempt: 0, startedAt });
  const ideationMessages: ChatMessage[] = buildIdeationMessages(config, topic, recentTitles);
  const details: string[] = [];
  let blueprint: QuestionBlueprint | null = null;

  for (let i = 1; i <= IDEATION_ATTEMPTS && !blueprint; i++) {
    throwIfAborted();
    let text: string;
    let ir: BudgetedResult | null = null;
    try {
      ir = await budgetedChat({
        operation: 'questionGeneration',
        settings: ideationSettings,
        messages: ideationMessages,
        jsonMode: true,
        pinnedIndices: ideationMessages.map((_, idx) => idx),
        signal,
      });
      text = ir.text;
    } catch (e) {
      stageTelemetry('stage1-ideation', i, null, ideationMessages, 'error');
      if (nonRetryable(e)) {
        report({ phase: 'failed', ideation: 'failed' });
        throw new GenerationError(e.message, details);
      }
      details.push(`ideation attempt ${i}: ${e instanceof Error ? e.message : String(e)}`);
      ideationMessages.push({
        role: 'user',
        content: 'Your previous response could not be processed. Return ONLY the blueprint JSON object.',
      });
      continue;
    }
    stageTelemetry('stage1-ideation', i, ir, ideationMessages);
    try {
      const parsed = blueprintSchema.parse(JSON.parse(extractJson(text)));
      // Debugging blueprints must name the planted bug; coding ones must not need it.
      if (config.type === 'debugging' && !parsed.bug_nature) {
        throw new Error('debugging blueprints must describe the bug in "bug_nature"');
      }
      blueprint = parsed;
    } catch (e) {
      logTelemetry({ stage: 'stage1-ideation', attempt: i, accepted: false, detail: 'invalid blueprint' });
      details.push(`ideation attempt ${i}: invalid blueprint — ${schemaIssue(e, text)}`);
      if (i === IDEATION_ATTEMPTS) break;
      ideationMessages.push({ role: 'assistant', content: text.slice(0, 1500) });
      ideationMessages.push({
        role: 'user',
        content: `Your blueprint failed validation: ${schemaIssue(e, text)}\nReturn ONLY the corrected blueprint JSON object.`,
      });
    }
  }
  if (!blueprint) {
    report({ phase: 'failed', ideation: 'failed' });
    throw new GenerationError(`Question ideation failed after ${IDEATION_ATTEMPTS} attempts.`, details);
  }
  report({ phase: 'generating', ideation: 'done' });

  // ================= Stage 2 <-> 3 — generate + validate loop =================
  const messages: ChatMessage[] = buildMessages(config, topic, recentTitles, blueprint);
  let attempts = 0;
  let truncationCorrections = 0;
  let truncatedFail = false;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    attempts = attempt;
    throwIfAborted();
    const fixing = attempt > 1;
    report({
      phase: fixing ? 'fixing' : 'generating',
      attempt,
      generating: 'running',
      validating: fixing ? 'fixing' : 'pending',
    });

    // ---- Stage 2: generation ----
    let text: string;
    let truncated = false;
    let gr: BudgetedResult | null = null;
    try {
      gr = await budgetedChat({
        operation: 'questionGeneration',
        settings: stage2Settings,
        messages,
        jsonMode: true,
        pinnedIndices: messages.map((_, idx) => idx),
        signal,
      });
      text = gr.text;
      truncated = gr.truncated;
    } catch (e) {
      stageTelemetry('stage2-generation', attempt, null, messages, 'error');
      if (nonRetryable(e)) {
        report({ phase: 'failed', generating: 'failed' });
        throw new GenerationError(e.message, details);
      }
      details.push(`attempt ${attempt}: ${e instanceof Error ? e.message : String(e)}`);
      messages.push({
        role: 'user',
        content: 'Your previous response could not be processed. Please return ONLY the JSON object again.',
      });
      continue;
    }
    stageTelemetry('stage2-generation', attempt, gr, messages, truncated ? 'truncated' : undefined);

    if (truncated) {
      // Output hit the max_tokens ceiling — the JSON is incomplete. Never accept it.
      details.push(
        `attempt ${attempt}: output truncated at the token ceiling (finish_reason=${gr?.finishReason ?? 'length'}); incomplete JSON discarded.`,
      );
      // One targeted size-budget correction (shrink the test-size constraint),
      // then fail fast — never another blind loop over a bloated prompt.
      if (truncationCorrections >= MAX_TRUNCATION_CORRECTIONS) {
        truncatedFail = true;
        break;
      }
      truncationCorrections++;
      messages.push({ role: 'assistant', content: text.slice(0, 2000) });
      messages.push({ role: 'user', content: testSizeBudgetCorrection() });
      continue;
    }

    let raw: GeneratedQuestionRaw;
    try {
      raw = generatedQuestionSchema.parse(JSON.parse(extractJson(text))) as GeneratedQuestionRaw;
    } catch (e) {
      details.push(`attempt ${attempt}: invalid JSON/schema — ${schemaIssue(e, text)}`);
      if (attempt === MAX_ATTEMPTS) break;
      messages.push({ role: 'assistant', content: text.slice(0, 2000) });
      messages.push({
        role: 'user',
        content: `Your previous response failed validation: ${schemaIssue(e, text)}\nReturn ONLY the corrected JSON object, with no markdown fences or commentary.`,
      });
      continue;
    }

    // ---- Stage 3: semantic (sandbox) validation ----
    // Generation is complete once we have valid JSON; mark it done so only the
    // validation stage shows a spinner from here on.
    throwIfAborted();
    report({ phase: 'validating', generating: 'done', validating: 'running' });
    const v0 = Date.now();
    try {
      await validate(raw);
      logTelemetry({ stage: 'stage3-validation', attempt, accepted: true, duration_ms: Date.now() - v0 });
      logTelemetry({
        stage: 'pipeline-done',
        attempt: attempts,
        total_ms: Date.now() - startedAt,
      });
      report({ phase: 'done', generating: 'done', validating: 'done' });
      return {
        raw,
        provider: `${settings.provider}:${settings.model || 'default'}`,
        attempts,
        blueprint,
      };
    } catch (e) {
      const issue = e instanceof Error ? e.message : String(e);
      logTelemetry({
        stage: 'stage3-validation',
        attempt,
        accepted: false,
        duration_ms: Date.now() - v0,
        detail: issue.slice(0, 200),
      });
      details.push(`attempt ${attempt}: question rejected — ${issue}`);
      if (attempt === MAX_ATTEMPTS) break;
      report({ phase: 'fixing', validating: 'fixing' });
      messages.push({ role: 'assistant', content: JSON.stringify(raw).slice(0, 3000) });
      messages.push({
        role: 'user',
        content:
          `Your question was REJECTED by automated validation:\n${issue}\n\n` +
          'Fix the problem and return the COMPLETE corrected JSON object with no markdown ' +
          'fences or commentary. The reference solution must compile and run correctly on ' +
          'every test — its executed output is the oracle for the expected outputs.',
      });
    }
  }

  report({ phase: 'failed' });
  logTelemetry({
    stage: 'pipeline-failed',
    attempt: attempts,
    total_ms: Date.now() - startedAt,
    detail: truncatedFail ? 'truncated at the token ceiling' : 'attempts exhausted',
  });
  if (truncatedFail) {
    throw new GenerationError(
      'Question generation failed: the output kept truncating at the token ceiling — the test-size ' +
        `budget was not respected (inline inputs <= ${MAX_INLINE_TEST_CHARS} chars; large tests via ` +
        'generator specs).',
      details,
    );
  }
  throw new GenerationError(`Question generation failed after ${MAX_ATTEMPTS} attempts.`, details);
}