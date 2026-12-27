import { createHash } from 'node:crypto';
import { getDb, queryOne } from './db.js';
import { logEvent, newId } from './events.js';
import { SandboxSession, normalizeOutput } from './sandbox/index.js';
import type { GeneratedQuestionRaw } from '../shared/schemas.js';
import type { AssessmentConfig, GeneratedTestCase, TestCategory } from '../shared/types.js';

export class QuestionValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QuestionValidationError';
  }
}

export interface StoredTest {
  kind: 'visible' | 'hidden';
  category: TestCategory;
  input: string;
  expectedOutput: string;
  ord: number;
}

export interface ValidationResult {
  questionId: string;
  contentHash: string;
  referenceMedianMs: number | null;
}

const RUN_LIMITS = { cpuSec: 2, memKb: 524288 }; // 2s CPU, 512MB

/** Precise first-difference hint so the LLM can self-correct its test expectations. */
function diffHint(expected: string, got: string): string {
  const e = normalizeOutput(expected);
  const g = normalizeOutput(got);
  let i = 0;
  while (i < e.length && i < g.length && e[i] === g[i]) i++;
  if (i >= e.length && i >= g.length) return 'outputs are identical after normalization';
  const ctx = (s: string) => JSON.stringify(s.slice(Math.max(0, i - 15), i + 45));
  return `first difference at char ${i} (lengths: expected ${e.length}, got ${g.length}) — expected ${ctx(e)} vs got ${ctx(g)}`;
}

/**
 * Validate a generated question end-to-end in the sandbox before it may become
 * an assessment: starter compiles, reference compiles, reference passes ALL
 * tests, starter fails >= 1 visible test without crashing/hanging.
 *
 * Hidden-test expectations are repaired against execution: LLMs are unreliable
 * at mentally computing expected outputs, but the reference solution IS the
 * oracle — if it compiles, runs cleanly and passes every visible test, its
 * actual output on a hidden input replaces the model's claimed expectation
 * (logged as `hidden_expectations_auto_repaired`). A reference that crashes,
 * hangs, or disagrees with a VISIBLE test is still rejected outright.
 */
export async function validateGeneratedQuestion(
  assessmentId: string,
  raw: GeneratedQuestionRaw,
): Promise<ValidationResult> {
  const db = getDb();

  const contentHash = createHash('sha256')
    .update(raw.buggy_starter_code + '\n---\n' + raw.problem_statement + '\n---\n' + raw.title)
    .digest('hex');

  // Dedupe against history (same content hash or same title). Skippable via
  // DAP_DISABLE_DEDUPE for e2e runs that intentionally reuse fixture questions.
  if (!process.env.DAP_DISABLE_DEDUPE) {
    const dup = queryOne<{ assessment_id: string; title: string }>(
      'SELECT assessment_id, title FROM questions WHERE content_hash = ? OR lower(title) = lower(?)',
      contentHash,
      raw.title,
    );
    if (dup) {
      throw new QuestionValidationError(
        `Duplicate question rejected (matches existing "${dup.title}"). Regenerating with a different problem.`,
      );
    }
  }

  // --- starter: must compile, must fail >=1 visible test, must not crash/hang ---
  const starterSession = await SandboxSession.create(raw.buggy_starter_code);
  try {
    const compile = await starterSession.compile();
    if (!compile.ok) {
      throw new QuestionValidationError(
        `Starter code does not compile (bugs must be logical, not syntactic):\n${compile.output.slice(0, 800)}`,
      );
    }
    const visibleTests: GeneratedTestCase[] = raw.visible_test_cases.map((t) => ({
      input: t.input,
      expectedOutput: t.expected_output,
      category: (t.category ?? 'normal') as TestCategory,
    }));
    let starterFailures = 0;
    for (const t of visibleTests) {
      const run = await starterSession.run(t.input, RUN_LIMITS);
      if (run.timedOut || run.error) {
        throw new QuestionValidationError(
          'Starter code crashes or hangs on a visible test; the challenge must test debugging, not crashes.',
        );
      }
      if (normalizeOutput(run.stdout) !== normalizeOutput(t.expectedOutput)) starterFailures++;
    }
    if (starterFailures === 0) {
      throw new QuestionValidationError(
        'Starter code passes all visible tests; the challenge has no debugging hook.',
      );
    }
  } finally {
    await starterSession.dispose();
  }

  // --- reference: must compile and pass every visible + hidden test ---
  type RawTest = GeneratedQuestionRaw['visible_test_cases'][number];
  const allTests: { kind: 'visible' | 'hidden'; t: RawTest }[] = [
    ...raw.visible_test_cases.map((t) => ({ kind: 'visible' as const, t })),
    ...raw.hidden_test_cases.map((t) => ({ kind: 'hidden' as const, t })),
  ];

  const refSession = await SandboxSession.create(raw.reference_solution);
  const refRuntimes: number[] = [];
  const repairs: { testNumber: number; input: string; claimed: string; actual: string }[] = [];
  try {
    const compile = await refSession.compile();
    if (!compile.ok) {
      throw new QuestionValidationError(
        `Reference solution does not compile — question rejected:\n${compile.output.slice(0, 800)}`,
      );
    }
    for (const { kind, t } of allTests) {
      const testNumber = allTests.findIndex((x) => x.t === t) + 1;
      const run = await refSession.run(t.input, RUN_LIMITS);
      if (run.runtimeMs != null) refRuntimes.push(run.runtimeMs);
      if (run.exitCode !== 0 || run.timedOut || run.error) {
        // The reference itself is broken — no ground truth available, reject.
        throw new QuestionValidationError(
          `Reference solution fails ${kind} test #${testNumber} for input ` +
            `${JSON.stringify(t.input.slice(0, 80))}: runtime error ` +
            `${run.error ?? (run.timedOut ? 'timeout' : `exit ${run.exitCode}`)}. Fix the reference solution.`,
        );
      }
      const passed = normalizeOutput(run.stdout) === normalizeOutput(t.expected_output);
      if (!passed) {
        if (kind === 'hidden') {
          // Reference ran cleanly and passed all visible tests (visible tests
          // come first in allTests) — trust its output as ground truth and
          // repair the model's mis-computed expectation.
          repairs.push({
            testNumber,
            input: t.input.slice(0, 80),
            claimed: t.expected_output.slice(0, 80),
            actual: run.stdout.slice(0, 80),
          });
          t.expected_output = run.stdout;
          continue;
        }
        throw new QuestionValidationError(
          `Reference solution fails visible test #${testNumber} for input ` +
            `${JSON.stringify(t.input.slice(0, 80))}: ${diffHint(t.expected_output, run.stdout)}. ` +
            'Fix the reference solution so it satisfies every visible test.',
        );
      }
    }
  } finally {
    await refSession.dispose();
  }

  if (repairs.length > 0) {
    logEvent(assessmentId, 'hidden_expectations_auto_repaired', {
      count: repairs.length,
      note:
        'Hidden test expectations replaced with the executed reference solution output (the reference is the oracle; LLM-computed expectations are unreliable).',
      samples: repairs.slice(0, 5),
    });
  }

  // --- persist ---
  const questionId = newId();
  const median =
    refRuntimes.length > 0
      ? refRuntimes.sort((a, b) => a - b)[Math.floor(refRuntimes.length / 2)]
      : null;

  db.prepare(
    `INSERT INTO questions (id, assessment_id, title, statement, input_format, output_format, constraints,
      expected_behaviour, intended_approach, starter_code, reference_code, bug_explanations_json, difficulty,
      topic, time_complexity, space_complexity, content_hash, generation_meta_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    questionId,
    assessmentId,
    raw.title,
    raw.problem_statement,
    raw.input_format,
    raw.output_format,
    raw.constraints,
    raw.expected_behaviour,
    raw.intended_approach,
    raw.buggy_starter_code,
    raw.reference_solution,
    JSON.stringify(raw.bug_explanations),
    raw.difficulty,
    raw.topic,
    raw.expected_time_complexity,
    raw.expected_space_complexity,
    contentHash,
    JSON.stringify({ referenceMedianMs: median }),
  );

  const insertTest = db.prepare(
    'INSERT INTO tests (question_id, kind, category, input, expected_output, ord) VALUES (?, ?, ?, ?, ?, ?)',
  );
  let ord = 0;
  for (const t of raw.visible_test_cases) {
    insertTest.run(questionId, 'visible', (t.category ?? 'normal') as TestCategory, t.input, t.expected_output, ord++);
  }
  for (const t of raw.hidden_test_cases) {
    insertTest.run(questionId, 'hidden', (t.category ?? 'normal') as TestCategory, t.input, t.expected_output, ord++);
  }

  return { questionId, contentHash, referenceMedianMs: median };
}