import { ZodError } from 'zod';
import {
  generatedQuestionSchema,
  blueprintSchema,
  type GeneratedQuestionRaw,
  type QuestionBlueprint,
} from '../../shared/schemas.js';
import type { AssessmentConfig, GenerationProgress } from '../../shared/types.js';
import { getLlmSettings } from '../settings.js';
import { buildMessages, buildIdeationMessages, ALL_TOPICS } from './prompt.js';
import { extractJson, LlmError, type ChatMessage } from './providers.js';
import { budgetedChat } from '../tokens/index.js';
import { stubQuestion } from './stub.js';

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
    try {
      text = (
        await budgetedChat({
          operation: 'questionGeneration',
          settings,
          messages: ideationMessages,
          jsonMode: true,
          pinnedIndices: ideationMessages.map((_, idx) => idx),
          signal,
        })
      ).text;
    } catch (e) {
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
    try {
      const parsed = blueprintSchema.parse(JSON.parse(extractJson(text)));
      // Debugging blueprints must name the planted bug; coding ones must not need it.
      if (config.type === 'debugging' && !parsed.bug_nature) {
        throw new Error('debugging blueprints must describe the bug in "bug_nature"');
      }
      blueprint = parsed;
    } catch (e) {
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
    try {
      const r = await budgetedChat({
        operation: 'questionGeneration',
        settings,
        messages,
        jsonMode: true,
        pinnedIndices: messages.map((_, idx) => idx),
        signal,
      });
      text = r.text;
      truncated = r.truncated;
    } catch (e) {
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

    if (truncated) {
      // Output hit the max_tokens ceiling — the JSON is incomplete. Never accept it.
      details.push(`attempt ${attempt}: output truncated at the token ceiling; incomplete JSON discarded.`);
      if (attempt === MAX_ATTEMPTS) break;
      messages.push({ role: 'assistant', content: text.slice(0, 2000) });
      messages.push({
        role: 'user',
        content:
          'Your previous response was cut off mid-JSON because it exceeded the output token ' +
          'limit. Produce a COMPLETE but more concise JSON object (shorter statement, smaller ' +
          'test inputs) that fits within the limit, with no markdown fences or commentary.',
      });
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
    try {
      await validate(raw);
      report({ phase: 'done', generating: 'done', validating: 'done' });
      return {
        raw,
        provider: `${settings.provider}:${settings.model || 'default'}`,
        attempts,
        blueprint,
      };
    } catch (e) {
      const issue = e instanceof Error ? e.message : String(e);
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
  throw new GenerationError(`Question generation failed after ${MAX_ATTEMPTS} attempts.`, details);
}