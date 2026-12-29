import { createHash } from 'node:crypto';
import { getDb, queryOne } from './db.js';
import { logEvent, newId } from './events.js';
import { SandboxSession, normalizeOutput } from './sandbox/index.js';
import type { GeneratedQuestionRaw } from '../shared/schemas.js';
import type { AssessmentType, GeneratedTestCase, TestCategory } from '../shared/types.js';
import { inlineTestBudgetIssue, materializeRawTestCase } from '../shared/generators.js';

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

/**
 * Validate a generated question end-to-end in the sandbox before it may become
 * an assessment. The reference solution must compile and run cleanly on every
 * test — it is the single oracle.
 *
 * The assessment TYPE decides the extra checks and what is persisted:
 *  - 'coding': clean challenge. No starter, no planted bug — the candidate
 *    writes the solution from scratch, so there is no debugging-hook check.
 *  - 'debugging': the buggy starter must compile and fail >= 1 visible test
 *    WITHOUT crashing/hanging (the bug must produce wrong output), and the
 *    bug explanations are stored for the post-assessment reveal.
 *
 * Test expectations are repaired against execution: LLMs are unreliable at
 * mentally computing expected outputs, but the reference solution IS the oracle
 * — if it compiles and runs cleanly, its actual output replaces the model's
 * claimed expectation on every test it disagrees with (visible AND hidden),
 * logged as `expectations_auto_repaired`. The debugging hook is then verified
 * against those repaired expectations. A reference that fails to compile,
 * crashes, or hangs is rejected outright (no ground truth available).
 */
export async function validateGeneratedQuestion(
  assessmentId: string,
  raw: GeneratedQuestionRaw,
  type: AssessmentType,
): Promise<ValidationResult> {
  const db = getDb();
  const debugging = type === 'debugging';

  // Debugging questions must actually carry the bug + its explanation.
  if (debugging) {
    if (!raw.buggy_starter_code || raw.buggy_starter_code.trim().length === 0) {
      throw new QuestionValidationError(
        'Debugging questions must include buggy_starter_code (a compilable program with a planted logical bug).',
      );
    }
    if (!raw.bug_explanations || raw.bug_explanations.length === 0) {
      throw new QuestionValidationError(
        'Debugging questions must include at least one bug_explanations entry (revealed after the assessment).',
      );
    }
  }

  // The content hash keys on the starter for debugging questions (that is the
  // distinguishing artifact) and on the reference solution for coding ones.
  const contentHash = createHash('sha256')
    .update(
      (debugging ? raw.buggy_starter_code : raw.reference_solution) +
        '\n---\n' +
        raw.problem_statement +
        '\n---\n' +
        raw.title,
    )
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

  // --- test payloads: budget check + generator expansion ---
  // Oversized INLINE literals are rejected here, before any sandbox run or LLM
  // retry can waste minutes on them (they are what used to blow the output
  // ceiling and trigger multi-minute truncation retries). Generator-backed
  // cases are expanded to literal stdin ONCE, here — legacy literal tests pass
  // through untouched, so stored questions and fixtures keep working.
  for (const t of [...raw.visible_test_cases, ...raw.hidden_test_cases]) {
    const issue = inlineTestBudgetIssue(t.input);
    if (issue) throw new QuestionValidationError(issue);
  }
  interface MaterializedTest {
    kind: 'visible' | 'hidden';
    category: TestCategory;
    input: string;
    expected_output: string;
  }
  const materializeList = (
    kind: 'visible' | 'hidden',
    cases: GeneratedQuestionRaw['visible_test_cases'],
  ): MaterializedTest[] =>
    cases.map((t) => {
      const { input, expected_output } = materializeRawTestCase(t);
      return { kind, category: (t.category ?? 'normal') as TestCategory, input, expected_output };
    });
  let visibleTests: MaterializedTest[];
  let hiddenTests: MaterializedTest[];
  try {
    visibleTests = materializeList('visible', raw.visible_test_cases);
    hiddenTests = materializeList('hidden', raw.hidden_test_cases);
  } catch (e) {
    throw new QuestionValidationError(
      `Generator-backed test rejected — ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  const allTests: MaterializedTest[] = [...visibleTests, ...hiddenTests];
  const generatorBacked = [...raw.visible_test_cases, ...raw.hidden_test_cases].filter(
    (t) => t.generator != null,
  ).length;

  // --- reference: must compile and run cleanly on every test; it is the oracle ---
  // Runs BEFORE the starter check so the debugging-hook verification below uses
  // the reference's actual outputs, not the model's (often mis-computed) claims.
  const refSession = await SandboxSession.create(raw.reference_solution);
  const refRuntimes: number[] = [];
  const repairs: { kind: 'visible' | 'hidden'; testNumber: number; input: string; claimed: string; actual: string }[] = [];
  try {
    const compile = await refSession.compile();
    if (!compile.ok) {
      throw new QuestionValidationError(
        `Reference solution does not compile — question rejected:\n${compile.output.slice(0, 800)}`,
      );
    }
    for (let i = 0; i < allTests.length; i++) {
      const t = allTests[i];
      const run = await refSession.run(t.input, RUN_LIMITS);
      if (run.runtimeMs != null) refRuntimes.push(run.runtimeMs);
      if (run.exitCode !== 0 || run.timedOut || run.error) {
        // The reference itself is broken — no ground truth available, reject.
        throw new QuestionValidationError(
          `Reference solution fails ${t.kind} test #${i + 1} for input ` +
            `${JSON.stringify(t.input.slice(0, 80))}: runtime error ` +
            `${run.error ?? (run.timedOut ? 'timeout' : `exit ${run.exitCode}`)}. Fix the reference solution.`,
        );
      }
      // A "large" test is a scale test: empty stdout means the reference bailed
      // out on an out-of-bounds input (e.g. k > n where the statement says
      // 1 <= k <= n) — reject so the fixture is regenerated instead of being
      // scored with empty expected/actual rows.
      if (t.category === 'large' && run.stdout.trim() === '') {
        throw new QuestionValidationError(
          `${t.kind} test #${i + 1} (category "large") produces EMPTY output on the reference ` +
            'solution — its input likely violates the stated constraints (for example k > n where ' +
            'the statement says 1 <= k <= n). Regenerate the large test with an in-bounds input ' +
            'that produces non-empty output.',
        );
      }
      const passed = normalizeOutput(run.stdout) === normalizeOutput(t.expected_output);
      if (!passed) {
        // The reference compiled and ran cleanly, so its output is authoritative.
        // LLM-computed expectations are unreliable — repair the claim (visible AND
        // hidden) instead of rejecting, and log every replacement for review.
        repairs.push({
          kind: t.kind,
          testNumber: i + 1,
          input: t.input.slice(0, 80),
          claimed: t.expected_output.slice(0, 80),
          actual: run.stdout.slice(0, 80),
        });
        t.expected_output = run.stdout;
      }
    }
  } finally {
    await refSession.dispose();
  }

  if (generatorBacked > 0) {
    logEvent(assessmentId, 'tests_materialized', {
      count: generatorBacked,
      note: 'Generator-backed test specs expanded to literal stdin before validation (large tests never inline element lists).',
    });
  }

  if (repairs.length > 0) {
    logEvent(assessmentId, 'expectations_auto_repaired', {
      count: repairs.length,
      note:
        'Test expectations replaced with the executed reference solution output (the reference is the oracle; LLM-computed expectations are unreliable).',
      samples: repairs.slice(0, 5),
    });
  }

  // --- debugging only: the starter must compile, fail >=1 visible test, and not
  // crash/hang. Checked against the (now repaired) visible expectations, so the
  // debugging hook is verified against what a correct program actually prints. ---
  if (debugging) {
    const starterSession = await SandboxSession.create(raw.buggy_starter_code as string);
    try {
      const compile = await starterSession.compile();
      if (!compile.ok) {
        throw new QuestionValidationError(
          `Starter code does not compile (bugs must be logical, not syntactic):\n${compile.output.slice(0, 800)}`,
        );
      }
      const starterVisible: GeneratedTestCase[] = visibleTests.map((t) => ({
        input: t.input,
        expectedOutput: t.expected_output,
        category: t.category,
      }));
      let starterFailures = 0;
      let visibleTestNumber = 0;
      for (const t of starterVisible) {
        visibleTestNumber++;
        const run = await starterSession.run(t.input, RUN_LIMITS);
        if (run.timedOut || run.error) {
          throw new QuestionValidationError(
            `Starter code crashes or hangs on visible test #${visibleTestNumber} (input: ` +
              `${JSON.stringify(t.input.slice(0, 60))}) — ${run.error ?? `exit ${run.exitCode}`}. A ` +
              'debugging-challenge bug must make the program print WRONG OUTPUT, never crash, hang, or ' +
              'access memory out of bounds; replace it with a logical error such as a wrong index, ' +
              'off-by-one condition, or incorrect formula.',
          );
        }
        if (normalizeOutput(run.stdout) !== normalizeOutput(t.expectedOutput)) starterFailures++;
      }
      if (starterFailures === 0) {
        throw new QuestionValidationError(
          'Starter code passes every visible test — the challenge has no debugging hook. The ' +
            'buggy starter must produce WRONG OUTPUT on at least one visible test case (the ' +
            'candidate must be able to detect the bug from the visible tests); a bug that only ' +
            'affects hidden or edge cases is not enough.',
        );
      }
    } finally {
      await starterSession.dispose();
    }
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
    // Debugging: store the buggy starter + explanations. Coding: empty starter /
    // no explanations (the columns remain so pre-type questions stay readable).
    debugging ? (raw.buggy_starter_code as string) : '',
    raw.reference_solution,
    debugging ? JSON.stringify(raw.bug_explanations) : '[]',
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
  for (const t of visibleTests) {
    insertTest.run(questionId, 'visible', t.category, t.input, t.expected_output, ord++);
  }
  for (const t of hiddenTests) {
    insertTest.run(questionId, 'hidden', t.category, t.input, t.expected_output, ord++);
  }

  return { questionId, contentHash, referenceMedianMs: median };
}