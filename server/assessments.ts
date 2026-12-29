import { getDb, queryAll, queryOne } from './db.js';
import {
  newId,
  logEvent,
  getEvents,
  captureSnapshot,
  getLastSnapshot,
  getSnapshots,
} from './events.js';
import { setStatus, getStatus } from './states.js';
import { parseConfig } from '../shared/schemas.js';
import type {
  AssessmentConfig,
  AssessmentStatus,
  AssessmentSummary,
  AssessmentType,
  AssessmentView,
  AiBudgetView,
  Difficulty,
  EventType,
  HintRecord,
  ScoreResult,
  TestCategory,
  VisibleTestResult,
  GenerationProgress,
} from '../shared/types.js';
import { EDGE_CATEGORIES } from '../shared/types.js';
import { computeScore, type ScoringInput } from '../shared/scoring.js';
import { generateQuestion, GenerationError, type ProgressReport } from './llm/index.js';
import { validateGeneratedQuestion, QuestionValidationError } from './questions.js';
import {
  SandboxSession,
  SandboxUnavailableError,
  normalizeOutput,
  getSandboxStatus,
  RUN_LIMITS_VISIBLE,
  RUN_LIMITS_HIDDEN,
} from './sandbox/index.js';
import { getAppSettings, getLlmSettings } from './settings.js';
import { buildReportMarkdown, reportFilename } from './report.js';

/** Parse the persisted generation-progress column; null when absent/empty. */
function parseGenerationProgress(json: string): GenerationProgress | null {
  if (!json || json === '{}') return null;
  try {
    const gp = JSON.parse(json) as Partial<GenerationProgress>;
    return gp && typeof gp === 'object' && gp.phase ? (gp as GenerationProgress) : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Row types
// ---------------------------------------------------------------------------

export interface AssessmentRow {
  id: string;
  status: AssessmentStatus;
  /** Assessment kind (debugging | coding); the source of truth for config.type. */
  type: AssessmentType;
  config_json: string;
  created_at: number;
  started_at: number | null;
  deadline_at: number | null;
  submitted_at: number | null;
  evaluated_at: number | null;
  time_used_s: number | null;
  working_code: string | null;
  final_code: string | null;
  status_history_json: string;
  attempts_used: number;
  score: number | null;
  score_json: string | null;
  report_text: string | null;
  reveal_hidden_snapshot: number | null;
  last_error: string | null;
  question_id: string | null;
  generation_progress_json: string;
  ai_tokens_used: number;
  ai_requests_used: number;
  ai_budget_exhausted: string | null;
  /** Owning account; null only for pre-auth legacy rows before adoption. */
  user_id: string | null;
}

export interface QuestionRow {
  id: string;
  assessment_id: string;
  title: string;
  statement: string;
  input_format: string;
  output_format: string;
  constraints: string;
  expected_behaviour: string;
  intended_approach: string;
  starter_code: string;
  reference_code: string;
  bug_explanations_json: string;
  difficulty: Difficulty;
  topic: string;
  time_complexity: string;
  space_complexity: string;
  content_hash: string;
  generation_meta_json: string;
}

export interface TestRow {
  id: number;
  kind: 'visible' | 'hidden';
  category: TestCategory;
  input: string;
  expected_output: string;
  ord: number;
}

export interface RunRow {
  id: number;
  ts: number;
  kind: 'visible' | 'hidden';
  compile_ok: number;
  compile_output: string;
  results_json: string;
  duration_ms: number;
  backend: string;
}

export function getAssessmentRow(id: string): AssessmentRow | undefined {
  return queryOne<AssessmentRow>('SELECT * FROM assessments WHERE id = ?', id);
}

/**
 * Parse the persisted config with the `type` COLUMN as the source of truth.
 * Rows created before the type column existed lack `type` in config_json, so
 * the backfilled column value wins; for newer rows the two already agree.
 */
function loadConfig(row: { config_json: string; type: string }): AssessmentConfig {
  const config = JSON.parse(row.config_json) as AssessmentConfig;
  if (row.type === 'debugging' || row.type === 'coding') config.type = row.type;
  return config;
}

export function getQuestionRow(id: string): QuestionRow | undefined {
  return queryOne<QuestionRow>('SELECT * FROM questions WHERE id = ?', id);
}

export function getTests(questionId: string, kinds: ('visible' | 'hidden')[]): TestRow[] {
  const placeholders = kinds.map(() => '?').join(',');
  return queryAll<TestRow>(
    `SELECT id, kind, category, input, expected_output, ord FROM tests WHERE question_id = ? AND kind IN (${placeholders}) ORDER BY ord, id`,
    questionId,
    ...kinds,
  );
}

export function getRuns(assessmentId: string, kind?: 'visible' | 'hidden'): RunRow[] {
  if (kind) {
    return queryAll<RunRow>(
      'SELECT * FROM test_runs WHERE assessment_id = ? AND kind = ? ORDER BY ts, id',
      assessmentId,
      kind,
    );
  }
  return queryAll<RunRow>(
    'SELECT * FROM test_runs WHERE assessment_id = ? ORDER BY ts, id',
    assessmentId,
  );
}

// ---------------------------------------------------------------------------
// Creation + generation pipeline
// ---------------------------------------------------------------------------

/**
 * Wipe every assessment and everything hanging off it — questions, tests,
 * runs, snapshots, events and assistant chats all cascade (ON DELETE CASCADE,
 * PRAGMA foreign_keys is ON). Server configuration (LLM + app settings) is
 * deliberately kept: it is platform config, not account data. Returns the
 * number of assessments that were removed.
 */
export function clearAccountData(userId?: string): number {
  const db = getDb();
  const before = userId
    ? queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM assessments WHERE user_id = ?', userId)
    : queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM assessments');
  if (userId) db.prepare('DELETE FROM assessments WHERE user_id = ?').run(userId);
  else db.prepare('DELETE FROM assessments').run();
  return before?.n ?? 0;
}

export function createAssessment(configInput: unknown, userId?: string): string {
  const config = parseConfig(configInput);
  const db = getDb();
  const id = newId();
  db.prepare(
    `INSERT INTO assessments (id, status, config_json, type, created_at, status_history_json, attempts_used, user_id)
     VALUES (?, 'IDLE', ?, ?, ?, '[]', 0, ?)`,
  ).run(id, JSON.stringify(config), config.type, Date.now(), userId ?? null);
  logEvent(id, 'assessment_started', { config });
  setStatus(id, 'GENERATING_QUESTION');
  // Fire-and-forget; errors are recorded on the row and surfaced in the UI.
  void runGeneration(id).catch(() => {
    /* already handled inside runGeneration */
  });
  return id;
}

/** In-flight generation controllers, keyed by assessment id, for cancellation. */
const activeGenerations = new Map<string, AbortController>();

async function runGeneration(assessmentId: string): Promise<void> {
  const row = getAssessmentRow(assessmentId);
  if (!row) return;
  const config = loadConfig(row);
  const controller = new AbortController();
  activeGenerations.set(assessmentId, controller);

  // Live three-stage progress: merge a patch, stamp updatedAt, persist on the row.
  let progress: GenerationProgress = {
    phase: 'ideation',
    attempt: 0,
    ideation: 'pending',
    generating: 'pending',
    validating: 'pending',
    startedAt: Date.now(),
    updatedAt: Date.now(),
  };
  const persist = () =>
    getDb()
      .prepare('UPDATE assessments SET generation_progress_json = ? WHERE id = ?')
      .run(JSON.stringify(progress), assessmentId);
  const report: ProgressReport = (patch) => {
    progress = { ...progress, ...patch, updatedAt: Date.now() };
    persist();
  };
  persist(); // reset any stale progress from a previous attempt/retry

  try {
    const db = getDb();
    const recent = queryAll<{ title: string }>(
      'SELECT title FROM questions ORDER BY rowid DESC LIMIT 10',
    );
    let questionId = '';
    const outcome = await generateQuestion(
      config,
      recent.map((r) => r.title),
      async (raw) => {
        const v = await validateGeneratedQuestion(assessmentId, raw, config.type);
        questionId = v.questionId;
      },
      report,
      controller.signal,
      row.user_id ?? undefined,
    );
    // Cancelled mid-generation (e.g. the stub finished but cancel landed): leave
    // the row CANCELLED — cancelGeneration() already recorded it. Validation is
    // sandbox work (not abortable), so it may have persisted a question just
    // before the cancel landed; drop that orphan so it cannot pollute dedupe —
    // the cancelled assessment will never reference it.
    if (controller.signal.aborted) {
      if (questionId) db.prepare('DELETE FROM questions WHERE id = ?').run(questionId);
      return;
    }
    db.prepare('UPDATE assessments SET question_id = ? WHERE id = ?').run(questionId, assessmentId);
    logEvent(assessmentId, 'question_generated', {
      title: outcome.raw.title,
      topic: outcome.raw.topic,
      provider: outcome.provider,
      attempts: outcome.attempts,
      visibleCount: outcome.raw.visible_test_cases.length,
      hiddenCount: outcome.raw.hidden_test_cases.length,
    });
    setStatus(assessmentId, 'READY');
  } catch (e) {
    if (controller.signal.aborted) {
      // cancelGeneration() already moved the row to CANCELLED and logged it.
      return;
    }
    let message: string;
    let details: string[] = [];
    if (e instanceof GenerationError) {
      message = e.message;
      details = e.details;
    } else if (e instanceof QuestionValidationError) {
      message = `Generated question rejected: ${e.message}`;
    } else if (e instanceof SandboxUnavailableError) {
      message = `Sandbox unavailable — cannot validate the generated question: ${e.message}`;
      details = [e.instructions];
    } else {
      message = e instanceof Error ? e.message : String(e);
    }
    const full = [message, ...details].join('\n');
    getDb()
      .prepare('UPDATE assessments SET last_error = ? WHERE id = ?')
      .run(full.slice(0, 4000), assessmentId);
    logEvent(assessmentId, 'generation_failed', { message: full.slice(0, 2000) });
    try {
      setStatus(assessmentId, 'IDLE');
    } catch {
      /* row may already be gone */
    }
  } finally {
    activeGenerations.delete(assessmentId);
  }
}

/**
 * Abort an in-flight question generation. Only valid while GENERATING_QUESTION;
 * the row moves to CANCELLED and the in-flight LLM request is aborted.
 */
export function cancelGeneration(assessmentId: string): void {
  const row = getAssessmentRow(assessmentId);
  if (!row) throw new Error('Assessment not found');
  if (row.status !== 'GENERATING_QUESTION') {
    throw new Error('Only a question that is currently generating can be cancelled.');
  }
  activeGenerations.get(assessmentId)?.abort();
  setStatus(assessmentId, 'CANCELLED');
  getDb()
    .prepare("UPDATE assessments SET generation_progress_json = '{}' WHERE id = ?")
    .run(assessmentId);
  logEvent(assessmentId, 'generation_cancelled', {});
}

export async function retryGeneration(assessmentId: string): Promise<void> {
  const row = getAssessmentRow(assessmentId);
  if (!row || (row.status !== 'IDLE' && row.status !== 'CANCELLED')) {
    throw new Error('Retry is only possible from IDLE (after a failure) or CANCELLED.');
  }
  setStatus(assessmentId, 'GENERATING_QUESTION');
  getDb().prepare('UPDATE assessments SET last_error = NULL WHERE id = ?').run(assessmentId);
  await runGeneration(assessmentId);
}

// ---------------------------------------------------------------------------
// Assessment lifecycle actions
// ---------------------------------------------------------------------------

export function startAssessment(id: string): void {
  const row = getAssessmentRow(id);
  if (!row) throw new Error('Assessment not found');
  if (getStatus(id) !== 'READY') throw new Error('Assessment is not ready to start');
  const q = getQuestionRow(row.question_id!);
  if (!q) throw new Error('Question missing');
  const config = JSON.parse(row.config_json) as AssessmentConfig;
  const now = Date.now();
  getDb()
    .prepare('UPDATE assessments SET started_at = ?, deadline_at = ?, working_code = ? WHERE id = ?')
    .run(now, now + config.durationMin * 60_000, q.starter_code, id);
  setStatus(id, 'IN_PROGRESS');
  logEvent(id, 'starter_loaded', { len: q.starter_code.length });
  captureSnapshot(id, 'start', q.starter_code);
  if (config.aiAssistanceEnabled) {
    // Budget counters start at zero on the row; the event records what this
    // assessment's AI constraints are, so the report and evaluator see them.
    logEvent(id, 'ai_budget_initialized', {
      mode: config.aiAssistanceMode,
      tokenBudget: config.aiTokenBudget,
      perResponseLimit: config.aiMaxOutputTokens,
      maxRequests: config.aiMaxRequests,
      reasoningLevel: config.aiReasoningLevel,
    });
  }
}

const lastCodeEventTs = new Map<string, number>();

export function saveCode(id: string, code: string): void {
  const row = getAssessmentRow(id);
  if (!row) throw new Error('Assessment not found');
  const st = getStatus(id);
  if (st !== 'IN_PROGRESS' && st !== 'EVALUATED') {
    throw new Error('Code can only be edited while an assessment is in progress');
  }
  getDb().prepare('UPDATE assessments SET working_code = ? WHERE id = ?').run(code, id);

  const now = Date.now();
  const lastEvent = lastCodeEventTs.get(id) ?? 0;
  if (now - lastEvent > 5000) {
    lastCodeEventTs.set(id, now);
    logEvent(id, 'code_modified', { len: code.length });
  }
  const lastSnap = getLastSnapshot(id);
  if (!lastSnap || (now - lastSnap.ts > 30_000 && lastSnap.code !== code)) {
    captureSnapshot(id, 'autosave', code);
  }
}

export function resetCode(id: string): void {
  const row = getAssessmentRow(id);
  if (!row) throw new Error('Assessment not found');
  if (getStatus(id) !== 'IN_PROGRESS') throw new Error('Reset is only allowed while in progress');
  const q = getQuestionRow(row.question_id!);
  if (!q) throw new Error('Question missing');
  getDb().prepare('UPDATE assessments SET working_code = ? WHERE id = ?').run(q.starter_code, id);
  captureSnapshot(id, 'reset', q.starter_code);
  logEvent(id, 'code_reset', {});
}

interface ExecOutcome {
  compileOk: boolean;
  compileOutput: string;
  results: VisibleTestResult[];
  durationMs: number;
  backend: string;
}

async function executeTests(
  code: string,
  tests: TestRow[],
  limits: { cpuSec: number; memKb: number },
): Promise<ExecOutcome> {
  const t0 = Date.now();
  const session = await SandboxSession.create(code);
  try {
    const compile = await session.compile();
    if (!compile.ok) {
      return {
        compileOk: false,
        compileOutput: compile.output,
        results: [],
        durationMs: Date.now() - t0,
        backend: getSandboxStatus().active ?? 'none',
      };
    }
    const results: VisibleTestResult[] = [];
    for (const t of tests) {
      const run = await session.run(t.input, limits);
      const passed =
        run.exitCode === 0 && !run.timedOut && normalizeOutput(run.stdout) === normalizeOutput(t.expected_output);
      results.push({
        testId: t.id,
        passed,
        actual: run.stdout,
        runtimeMs: run.runtimeMs,
        memKb: run.memKb,
        error: run.truncated ? `${run.error ?? ''} (output truncated at 64KB)`.trim() : run.error,
      });
    }
    return {
      compileOk: true,
      compileOutput: '',
      results,
      durationMs: Date.now() - t0,
      backend: getSandboxStatus().active ?? 'none',
    };
  } finally {
    await session.dispose();
  }
}

function recordRun(assessmentId: string, kind: 'visible' | 'hidden', out: ExecOutcome): void {
  getDb()
    .prepare(
      `INSERT INTO test_runs (assessment_id, ts, kind, compile_ok, compile_output, results_json, duration_ms, backend)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      assessmentId,
      Date.now(),
      kind,
      out.compileOk ? 1 : 0,
      out.compileOutput,
      JSON.stringify(out.results),
      out.durationMs,
      out.backend,
    );
}

export async function runVisibleTestsAsync(id: string): Promise<ExecOutcome & { runId: number | null }> {
  const row = getAssessmentRow(id);
  if (!row) throw new Error('Assessment not found');
  if (getStatus(id) !== 'IN_PROGRESS') throw new Error('Visible tests can only run while in progress');
  // Null = never saved (not started yet). An EMPTY string is a legitimate
  // started state — the editor begins empty for clean problems — and running
  // it honestly produces a compile failure.
  if (row.working_code == null) throw new Error('No code saved yet');
  const q = getQuestionRow(row.question_id!);
  if (!q) throw new Error('Question missing');
  const tests = getTests(q.id, ['visible']);
  captureSnapshot(id, 'test_run', row.working_code);
  const out = await executeTests(row.working_code, tests, RUN_LIMITS_VISIBLE);
  recordRun(id, 'visible', out);

  if (!out.compileOk) {
    logEvent(id, 'compile_failed', { output: out.compileOutput.slice(0, 1500) });
  } else {
    const passed = out.results.filter((r) => r.passed).length;
    logEvent(id, 'tests_run', { passed, total: out.results.length, durationMs: out.durationMs });
    if (passed === out.results.length) {
      logEvent(id, 'tests_passed', { passed, total: out.results.length });
    } else {
      logEvent(id, 'tests_failed', {
        passed,
        total: out.results.length,
        failedIds: out.results.filter((r) => !r.passed).map((r) => r.testId),
      });
    }
  }
  const lastRun = getRuns(id, 'visible').at(-1);
  return { ...out, runId: lastRun?.id ?? null };
}

export interface SubmitOutcome {
  hiddenPassed: number;
  hiddenTotal: number;
  failureCategories: { category: TestCategory; failed: number; total: number }[];
  score: ScoreResult;
  status: AssessmentStatus;
  canRevise: boolean;
}

export async function submitAssessment(id: string, opts: { auto?: boolean } = {}): Promise<SubmitOutcome> {
  const row = getAssessmentRow(id);
  if (!row) throw new Error('Assessment not found');
  let st = getStatus(id);
  const config = JSON.parse(row.config_json) as AssessmentConfig;
  const now = Date.now();

  if (st === 'EVALUATED') {
    // Revise & resubmit path.
    if (row.attempts_used >= config.maxAttempts) {
      throw new Error('No submission attempts remaining');
    }
    if (row.deadline_at && now > row.deadline_at) {
      throw new Error('The deadline has passed; no further submissions are allowed');
    }
    setStatus(id, 'IN_PROGRESS');
    st = 'IN_PROGRESS';
  }
  if (st !== 'IN_PROGRESS') {
    throw new Error(`Cannot submit from status ${st}`);
  }
  if (row.working_code == null) throw new Error('No code saved yet');

  const q = getQuestionRow(row.question_id!);
  if (!q) throw new Error('Question missing');

  if (opts.auto) logEvent(id, 'timeout_auto_submit', {});
  logEvent(id, 'submission_attempted', { attempt: row.attempts_used + 1, auto: !!opts.auto });

  const submittedAt = Date.now();
  const timeUsedS = row.started_at ? (submittedAt - row.started_at) / 1000 : 0;
  captureSnapshot(id, 'submit', row.working_code);
  getDb()
    .prepare(
      'UPDATE assessments SET final_code = ?, submitted_at = ?, time_used_s = ?, attempts_used = attempts_used + 1 WHERE id = ?',
    )
    .run(row.working_code, submittedAt, timeUsedS, id);

  setStatus(id, 'SUBMITTED');
  logEvent(id, 'submitted', { attempt: row.attempts_used + 1, auto: !!opts.auto });
  setStatus(id, 'RUNNING_HIDDEN_TESTS');

  const hiddenTests = getTests(q.id, ['hidden']);
  const out = await executeTests(row.working_code, hiddenTests, RUN_LIMITS_HIDDEN);
  recordRun(id, 'hidden', out);

  const hiddenPassed = out.results.filter((r) => r.passed).length;
  const hiddenTotal = hiddenTests.length;
  logEvent(id, 'hidden_evaluation_completed', {
    passed: hiddenPassed,
    total: hiddenTotal,
    compileOk: out.compileOk,
  });

  // --- scoring ---
  const visibleRuns = getRuns(id, 'visible');
  const lastVisible = visibleRuns.at(-1);
  const lastVisibleResults: VisibleTestResult[] = lastVisible
    ? (JSON.parse(lastVisible.results_json) as VisibleTestResult[])
    : [];
  const visibleTotal = tests_count(id, 'visible');
  const visiblePassed = lastVisibleResults.filter((r) => r.passed).length;

  const categoryById = new Map(hiddenTests.map((t) => [t.id, t.category]));
  const edgeTests = hiddenTests.filter((t) => EDGE_CATEGORIES.includes(t.category));
  const edgePassed = out.results.filter((r) => {
    const cat = categoryById.get(r.testId);
    return cat && EDGE_CATEGORIES.includes(cat) && r.passed;
  }).length;

  const allRuns = getRuns(id);
  const compileRuns = allRuns.length;
  const compileFailures = allRuns.filter((r) => !r.compile_ok).length;

  const hiddenRuntimes = out.results.map((r) => r.runtimeMs).filter((x): x is number => x != null);
  const submittedMedianMs =
    hiddenRuntimes.length > 0
      ? hiddenRuntimes.sort((a, b) => a - b)[Math.floor(hiddenRuntimes.length / 2)]
      : null;
  let referenceMedianMs: number | null = null;
  try {
    referenceMedianMs = (JSON.parse(q.generation_meta_json) as { referenceMedianMs?: number })
      .referenceMedianMs ?? null;
  } catch {
    /* ignore */
  }

  const hintsUsed = getEvents(id).filter((e) => e.type === 'hint_requested').length;
  const app = getAppSettings(row.user_id ?? undefined);

  const scoreInput: ScoringInput = {
    hiddenTotal,
    hiddenPassed,
    visibleTotal,
    visiblePassed,
    edgeTotal: edgeTests.length,
    edgePassed,
    // Per-category counts so section 10's edge basis reconciles against the
    // appendix's hidden-test rows instead of silently disagreeing with them.
    edgeCategoryBreakdown: EDGE_CATEGORIES.map((c) => {
      const n = edgeTests.filter((t) => t.category === c).length;
      return n > 0 ? `${c}×${n}` : null;
    })
      .filter(Boolean)
      .join(', ') || undefined,
    compileRuns,
    compileFailures,
    submittedMedianMs,
    referenceMedianMs,
    timeUsedS,
    durationS: config.durationMin * 60,
    hintsUsed,
    hintPenaltyEach: app.hintPenaltyEach,
  };
  const score = computeScore(scoreInput);

  const failureMap = new Map<TestCategory, { failed: number; total: number }>();
  for (const r of out.results) {
    const cat = categoryById.get(r.testId) ?? 'normal';
    const entry = failureMap.get(cat) ?? { failed: 0, total: 0 };
    entry.total++;
    if (!r.passed) entry.failed++;
    failureMap.set(cat, entry);
  }
  const failureCategories = [...failureMap.entries()].map(([category, v]) => ({
    category,
    failed: v.failed,
    total: v.total,
  }));

  getDb()
    .prepare('UPDATE assessments SET score = ?, score_json = ?, evaluated_at = ?, reveal_hidden_snapshot = ? WHERE id = ?')
    .run(score.total, JSON.stringify(score), Date.now(), config.revealHiddenAfter ? 1 : 0, id);

  setStatus(id, 'EVALUATED');

  const attemptsUsed = row.attempts_used + 1;
  const deadlinePassed = row.deadline_at != null && Date.now() > row.deadline_at;
  const canRevise = attemptsUsed < config.maxAttempts && !deadlinePassed && !opts.auto;

  if (!canRevise) {
    await finishAssessment(id);
  }

  return {
    hiddenPassed: out.compileOk ? hiddenPassed : 0,
    hiddenTotal,
    failureCategories,
    score,
    status: canRevise ? 'EVALUATED' : 'REPORT_GENERATED',
    canRevise,
  };
}

function tests_count(assessmentId: string, kind: 'visible' | 'hidden'): number {
  const row = getAssessmentRow(assessmentId);
  if (!row?.question_id) return 0;
  const q = getQuestionRow(row.question_id);
  if (!q) return 0;
  return getTests(q.id, [kind]).length;
}

/**
 * Client-safe AI budget + collaboration counters for one assessment.
 * Token figures mix provider-actual and estimated values; `estimatedTurns`
 * discloses how many recorded turns are estimates (never presented as exact).
 */
export function getAiBudgetView(assessmentId: string): AiBudgetView {
  const row = getAssessmentRow(assessmentId)!;
  const config = JSON.parse(row.config_json) as AssessmentConfig;
  const provider = getLlmSettings(row.user_id ?? undefined).provider;
  const used = row.ai_tokens_used ?? 0;
  const counts = queryOne<{ estimated: number; blocked: number; codeGen: number; inserts: number }>(
    `SELECT
       COALESCE(SUM(CASE WHEN tokens_estimated = 1 THEN 1 ELSE 0 END), 0) AS estimated,
       COALESCE(SUM(blocked), 0) AS blocked,
       COALESCE(SUM(code_generated), 0) AS codeGen
     FROM assistant_messages WHERE assessment_id = ? AND role = 'assistant'`,
    assessmentId,
  );
  const inserts = Number(
    queryOne<{ c: number | bigint }>(
      "SELECT COUNT(*) AS c FROM events WHERE assessment_id = ? AND type = 'code_inserted_from_assistant'",
      assessmentId,
    )?.c ?? 0,
  );
  return {
    mode: config.aiAssistanceMode,
    totalTokens: config.aiTokenBudget,
    usedTokens: used,
    remainingTokens: Math.max(0, config.aiTokenBudget - used),
    requestsUsed: row.ai_requests_used ?? 0,
    requestsMax: config.aiMaxRequests,
    perResponseLimit: config.aiMaxOutputTokens,
    reasoningLevel: config.aiReasoningLevel,
    // Only the OpenAI-compatible client sends a reasoning parameter; the stub
    // and the Anthropic-compatible client do not — the UI warns accordingly.
    reasoningApplied:
      config.aiReasoningLevel !== 'off' && provider === 'openai',
    estimatedTurns: Number(counts?.estimated ?? 0),
    blockedTurns: Number(counts?.blocked ?? 0),
    codeGeneratedTurns: Number(counts?.codeGen ?? 0),
    codeInserts: inserts,
    exhausted:
      row.ai_budget_exhausted === 'tokens' || row.ai_budget_exhausted === 'requests'
        ? row.ai_budget_exhausted
        : null,
  };
}

/** Generate the report and move EVALUATED -> REPORT_GENERATED (terminal). */
export async function finishAssessment(id: string): Promise<void> {
  const row = getAssessmentRow(id);
  if (!row) throw new Error('Assessment not found');
  if (getStatus(id) !== 'EVALUATED') throw new Error('Cannot generate a report unless evaluation is complete');
  const markdown = buildReportMarkdown(id);
  getDb().prepare('UPDATE assessments SET report_text = ? WHERE id = ?').run(markdown, id);
  logEvent(id, 'report_generated', { filename: reportFilename(row) });
  setStatus(id, 'REPORT_GENERATED');
}

/**
 * Topic → the algorithmic phase a debugging hint 1 may name. Deliberately
 * coarse: it points at WHERE to think (the task's own examples: neighbour
 * traversal, boundary handling), never at the planted bug itself.
 */
const DEBUGGING_PHASE: Record<string, string> = {
  graphs: 'neighbour-traversal',
  bfs: 'graph-traversal',
  dfs: 'graph-traversal',
  trees: 'tree-traversal',
  'two pointers': 'index-traversal',
  'sliding windows': 'window-boundary',
  'binary search': 'search-boundary',
  sorting: 'partition-and-boundary',
  'hash maps': 'bucket-accumulation',
  'basic dynamic programming': 'state-transition',
  strings: 'character-scanning',
  arrays: 'index-and-boundary',
  indexing: 'index-and-boundary',
  '2d arrays': 'index-and-boundary',
  loops: 'loop-boundary',
  recursion: 'recursive-descent',
  'stack and queue': 'traversal-and-boundary',
  'linked lists': 'traversal-and-boundary',
};

export function requestHint(id: string): HintRecord {
  const row = getAssessmentRow(id);
  if (!row) throw new Error('Assessment not found');
  if (getStatus(id) !== 'IN_PROGRESS') throw new Error('Hints are only available while in progress');
  const config = loadConfig(row);
  if (!config.hintsEnabled) throw new Error('Hints are disabled for this assessment');
  const q = getQuestionRow(row.question_id!);
  if (!q) throw new Error('Question missing');

  const hintEvents = getEvents(id).filter((e) => e.type === 'hint_requested');
  const index = hintEvents.length;
  if (index >= 3) throw new Error('All hints have been revealed');

  let text: string;
  if (config.type === 'debugging') {
    // Debugging hints are tiered and spoiler-free by design: hint 1 names the
    // algorithmic PHASE to think in, hint 2 asks an invariant question about
    // loop bounds, hint 3 lists edge-case CATEGORIES. None may quote the
    // suspect line, state the fix condition, or plug in instance values — the
    // bug explanations stay sealed until the post-assessment report.
    if (index === 0) {
      const phase = DEBUGGING_PHASE[q.topic.toLowerCase()] ?? 'data-processing';
      text =
        `This challenge is about ${q.topic.toLowerCase()} — focus on the ${phase} phase of the program. ` +
        'The starter compiles and runs, so the defect is logical: trace one failing visible test by hand through that phase, ' +
        'comparing what your code does with what the problem statement says it should do.';
    } else if (index === 1) {
      text =
        'Off-by-one check: pick the loop or range that walks the data and ask whether it covers exactly the right ' +
        'elements — does it start one step late, or stop one step early? Decide that for yourself on a two-element ' +
        'input before changing any code.';
    } else {
      // Hint 3 only unlocks once the candidate has a concrete failure to reason
      // about: a visible run that failed (failing test or compile error).
      const hasFailure = getRuns(id, 'visible').some((r) => {
        if (r.compile_ok === 0) return true;
        try {
          return (JSON.parse(r.results_json) as { passed: boolean }[]).some((t) => t.passed === false);
        } catch {
          return false;
        }
      });
      if (!hasFailure) {
        throw new Error(
          'Hint 3 unlocks after a visible test run that fails — run the visible tests first so you have a concrete failure to reason about.',
        );
      }
      text =
        'Edge-case categories for inputs like this one: empty input, a single element, repeated or duplicate elements, ' +
        'self-loops or disconnected parts, and values at the extreme boundaries. Construct your own input for one of ' +
        'these categories and run it against the visible tests.';
    }
  } else {
    // Coding hints (no planted bug to trace): progressive nudges derived from
    // the question's intended approach — understand the problem, outline the
    // approach, then the key insight.
    const approach = q.intended_approach.trim();
    const sentences = approach.split(/(?<=[.!?])\s+/).filter(Boolean);
    if (index === 0) {
      text =
        `This challenge is about ${q.topic.toLowerCase()}. Before coding, restate the problem in your own ` +
        'words: what exactly does the program read, what must it print, and which edge cases (empty input, ' +
        'a single element, duplicates, boundaries, negatives) should your solution handle?';
    } else if (index === 1) {
      const outline =
        sentences.length > 1
          ? sentences.slice(0, Math.ceil(sentences.length / 2)).join(' ')
          : approach;
      text = `Approach outline: ${outline}`;
    } else {
      text = `Key insight — the intended approach: ${approach}`;
    }
  }

  logEvent(id, 'hint_requested', { index: index + 1, text });
  return { index: index + 1, text, ts: Date.now() };
}

// ---------------------------------------------------------------------------
// Timeout sweeper
// ---------------------------------------------------------------------------

let sweepBusy = false;

export async function timeoutSweep(): Promise<void> {
  if (sweepBusy) return;
  sweepBusy = true;
  try {
    const db = getDb();
    const now = Date.now();
    const expired = db
      .prepare(
        `SELECT id, status FROM assessments
         WHERE status IN ('IN_PROGRESS', 'EVALUATED') AND deadline_at IS NOT NULL AND deadline_at < ?`,
      )
      .all(now) as { id: string; status: string }[];
    for (const { id, status } of expired) {
      try {
        if (status === 'IN_PROGRESS') {
          await submitAssessment(id, { auto: true });
        } else {
          await finishAssessment(id);
        }
      } catch {
        /* keep sweeping other rows */
      }
    }
  } finally {
    sweepBusy = false;
  }
}

export function startTimer(intervalMs = 1000): NodeJS.Timeout {
  return setInterval(() => {
    void timeoutSweep().catch(() => {
      /* logged elsewhere */
    });
  }, intervalMs);
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export function listAssessments(userId?: string): AssessmentSummary[] {
  const rows = queryAll<Record<string, unknown>>(
    `SELECT a.id, a.status, a.type, a.created_at, a.started_at, a.deadline_at, a.submitted_at, a.time_used_s,
            a.score, a.attempts_used, a.config_json, q.title, q.topic, q.difficulty
     FROM assessments a LEFT JOIN questions q ON q.id = a.question_id
     ${userId ? 'WHERE a.user_id = ?' : ''}
     ORDER BY a.created_at DESC`,
    ...(userId ? [userId] : []),
  );
  return rows.map((r) => {
    const config = JSON.parse(r.config_json as string) as AssessmentConfig;
    return {
      id: r.id as string,
      status: r.status as AssessmentStatus,
      type: (r.type as AssessmentType) ?? config.type ?? 'coding',
      title: (r.title as string) ?? null,
      difficulty: (r.difficulty as Difficulty) ?? config.difficulty,
      topic: (r.topic as string) ?? config.topic,
      createdAt: r.created_at as number,
      startedAt: (r.started_at as number) ?? null,
      deadlineAt: (r.deadline_at as number) ?? null,
      submittedAt: (r.submitted_at as number) ?? null,
      timeUsedS: (r.time_used_s as number) ?? null,
      score: (r.score as number) ?? null,
      attemptsUsed: r.attempts_used as number,
    };
  });
}

export function getActiveAssessmentId(userId?: string): string | null {
  const row = queryOne<{ id: string }>(
    `SELECT id FROM assessments
     WHERE status IN ('READY','IN_PROGRESS','EVALUATED','GENERATING_QUESTION')
       ${userId ? 'AND user_id = ?' : ''}
     ORDER BY created_at DESC LIMIT 1`,
    ...(userId ? [userId] : []),
  );
  return row?.id ?? null;
}

/**
 * Retention: delete assessments completed longer than `retentionDays` ago.
 * `PRAGMA foreign_keys = ON` makes the cascade drop their questions/tests/
 * events/snapshots/runs/messages. The currently-active assessment is never
 * purged and in-progress work is left untouched. retentionDays <= 0 disables.
 * Returns how many were removed.
 */
export function purgeOldAssessments(retentionDays: number): number {
  if (!Number.isFinite(retentionDays) || retentionDays <= 0) return 0;
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  const activeId = getActiveAssessmentId() ?? '';
  const victims = queryAll<{ id: string }>(
    `SELECT id FROM assessments
      WHERE status IN ('EVALUATED','REPORT_GENERATED')
        AND COALESCE(evaluated_at, submitted_at, created_at) < ?
        AND id <> ?`,
    cutoff,
    activeId,
  );
  if (victims.length === 0) return 0;
  const del = getDb().prepare('DELETE FROM assessments WHERE id = ?');
  for (const v of victims) del.run(v.id);
  return victims.length;
}

/**
 * Client-safe projection. Built field-by-field on purpose: hidden test rows,
 * the reference solution, intended approach and bug explanations are NEVER
 * included before (or after) submission except through the report.
 */
export function getAssessmentView(id: string): AssessmentView {
  const row = getAssessmentRow(id);
  if (!row) throw new Error('Assessment not found');
  const config = loadConfig(row);
  const st = getStatus(id);
  const q = row.question_id ? getQuestionRow(row.question_id) : undefined;
  const now = Date.now();

  const visibleTests = q ? getTests(q.id, ['visible']) : [];
  const hiddenTests = q ? getTests(q.id, ['hidden']) : [];

  const visibleRuns = getRuns(id, 'visible').map((r) => ({
    id: r.id,
    ts: r.ts,
    compileOk: !!r.compile_ok,
    compileOutput: r.compile_output,
    durationMs: r.duration_ms,
    results: JSON.parse(r.results_json) as VisibleTestResult[],
  }));

  let hiddenSummary: AssessmentView['hiddenSummary'] = null;
  let score: ScoreResult | null = null;
  const postSubmit = ['SUBMITTED', 'RUNNING_HIDDEN_TESTS', 'EVALUATED', 'REPORT_GENERATED'].includes(st);
  if (postSubmit) {
    const hiddenRun = getRuns(id, 'hidden').at(-1);
    if (hiddenRun) {
      const results = JSON.parse(hiddenRun.results_json) as VisibleTestResult[];
      const categoryById = new Map(hiddenTests.map((t) => [t.id, t.category]));
      const failureMap = new Map<TestCategory, { failed: number; total: number }>();
      for (const r of results) {
        const cat = categoryById.get(r.testId) ?? 'normal';
        const entry = failureMap.get(cat) ?? { failed: 0, total: 0 };
        entry.total++;
        if (!r.passed) entry.failed++;
        failureMap.set(cat, entry);
      }
      hiddenSummary = {
        passed: results.filter((r) => r.passed).length,
        total: hiddenTests.length,
        failureCategories: [...failureMap.entries()].map(([category, v]) => ({
          category,
          failed: v.failed,
          total: v.total,
        })),
      };
    }
    if (row.score_json) score = JSON.parse(row.score_json) as ScoreResult;
  }

  const hintEvents = getEvents(id).filter((e) => e.type === 'hint_requested');
  const revealed: HintRecord[] = hintEvents.map((e) => {
    const p = JSON.parse(e.payload_json) as { index: number; text: string };
    return { index: p.index, text: p.text, ts: e.ts };
  });

  const events = getEvents(id).slice(-100).map((e) => ({
    id: e.id,
    ts: e.ts,
    type: e.type as EventType,
    payload: JSON.parse(e.payload_json) as Record<string, unknown>,
  }));

  const deadlinePassed = row.deadline_at != null && now > row.deadline_at;

  return {
    id: row.id,
    status: st,
    config,
    createdAt: row.created_at,
    startedAt: row.started_at,
    deadlineAt: row.deadline_at,
    serverNow: now,
    timeRemainingMs:
      st === 'IN_PROGRESS' || st === 'EVALUATED'
        ? row.deadline_at != null
          ? Math.max(0, row.deadline_at - now)
          : null
        : null,
    attemptsUsed: row.attempts_used,
    maxAttempts: config.maxAttempts,
    canRevise: st === 'EVALUATED' && row.attempts_used < config.maxAttempts && !deadlinePassed,
    canFinish: st === 'EVALUATED',
    question: q
      ? {
          title: q.title,
          statement: q.statement,
          inputFormat: q.input_format,
          outputFormat: q.output_format,
          constraints: q.constraints,
          expectedBehaviour: q.expected_behaviour,
          topic: q.topic,
          difficulty: q.difficulty,
          timeComplexity: q.time_complexity,
          spaceComplexity: q.space_complexity,
          starterCode: q.starter_code,
          visibleCount: visibleTests.length,
          hiddenCount: hiddenTests.length,
          examples: visibleTests.map((t) => ({ input: t.input, expectedOutput: t.expected_output })),
        }
      : null,
    workingCode: st === 'READY' ? null : row.working_code,
    finalCode: postSubmit ? row.final_code : null,
    visibleTestsMeta: visibleTests.map((t) => ({
      testId: t.id,
      input: t.input,
      expectedOutput: t.expected_output,
    })),
    visibleRuns,
    hints: config.hintsEnabled
      ? { enabled: true, revealed, max: 3 }
      : { enabled: false, revealed: [], max: 0 },
    aiBudget: config.aiAssistanceEnabled ? getAiBudgetView(id) : null,
    hiddenSummary: postSubmit ? hiddenSummary : null,
    score: postSubmit ? score : null,
    reportReady: st === 'REPORT_GENERATED' && !!row.report_text,
    revealHidden: !!row.reveal_hidden_snapshot,
    sandbox: {
      backend: getSandboxStatus().active,
      tier: getSandboxStatus().tier,
    },
    lastError: row.last_error,
    generationProgress: parseGenerationProgress(row.generation_progress_json),
    events,
  };
}

export function getReport(id: string): { markdown: string; filename: string } | null {
  const row = getAssessmentRow(id);
  if (!row) return null;
  let markdown = row.report_text;
  if (!markdown) {
    if (getStatus(id) !== 'EVALUATED' && getStatus(id) !== 'REPORT_GENERATED') return null;
    markdown = buildReportMarkdown(id);
    getDb().prepare('UPDATE assessments SET report_text = ? WHERE id = ?').run(markdown, id);
  }
  return { markdown, filename: reportFilename(row) };
}

export { getSnapshots, getEvents, reportFilename };