// Shared domain types used by both server and web.

export const ASSESSMENT_STATUSES = [
  'IDLE',
  'GENERATING_QUESTION',
  'CANCELLED',
  'READY',
  'IN_PROGRESS',
  'SUBMITTED',
  'RUNNING_HIDDEN_TESTS',
  'EVALUATED',
  'REPORT_GENERATED',
] as const;
export type AssessmentStatus = (typeof ASSESSMENT_STATUSES)[number];

export type Difficulty = 'Easy' | 'Medium' | 'Hard';

/**
 * What kind of challenge an assessment poses:
 * - 'debugging' — the candidate is given a compilable starter with a planted
 *   logical bug and must find and fix it (the classic debugging assessment).
 * - 'coding'    — the candidate gets a clean statement and an EMPTY editor and
 *   writes the solution from scratch with the AI assistant's help.
 * The type is chosen once, at generation time, and stored on the assessment;
 * it drives question generation, the editor's initial state, the hints, the
 * assistant contract and the report wording.
 */
export type AssessmentType = 'debugging' | 'coding';

/**
 * The candidate-facing assistant contract for one assessment:
 * - 'reference'     — read-only C++ reference (answers syntax/concepts, never
 *                     helps reason toward the bug or writes the fix).
 * - 'collaborative' — constrained coding assistant (explains, debugs, reviews
 *                     and generates code on request, inside the token budget).
 * Both modes are structurally sealed off from hidden tests / reference
 * solutions — the mode changes what the assistant SAYS, never what it can SEE.
 */
export type AssistantMode = 'reference' | 'collaborative';

/**
 * Per-assessment thinking/reasoning level (mapped to the provider parameter).
 * The levels are the ones reasoning-capable servers actually accept (probed on
 * Qwen4: none/minimal/low/high/xhigh — there is no "medium"); 'off' is sent as
 * reasoning_effort 'none'.
 */
export type AiReasoningLevel = 'off' | 'minimal' | 'low' | 'high' | 'xhigh';

export type TestCategory =
  | 'normal'
  | 'boundary'
  | 'empty'
  | 'duplicates'
  | 'large'
  | 'negative'
  | 'random';

export const TEST_CATEGORIES: TestCategory[] = [
  'normal',
  'boundary',
  'empty',
  'duplicates',
  'large',
  'negative',
  'random',
];

/** The edge-case categories that feed the "edge-case handling" score component. */
export const EDGE_CATEGORIES: TestCategory[] = [
  'boundary',
  'empty',
  'duplicates',
  'large',
  'negative',
];

export interface AssessmentConfig {
  /** Which kind of challenge this assessment is (see AssessmentType). */
  type: AssessmentType;
  difficulty: Difficulty;
  language: 'cpp17';
  /** Topic name from the topic bank, or 'mixed' for a random topic. */
  topic: string;
  visibleCount: number;
  hiddenCount: number;
  durationMin: number;
  maxAttempts: number;
  hintsEnabled: boolean;
  aiAssistanceEnabled: boolean;
  /** Which assistant contract this assessment uses (see AssistantMode). */
  aiAssistanceMode: AssistantMode;
  /** Total AI token budget (input + output) for the whole assessment. */
  aiTokenBudget: number;
  /** Output-token ceiling sent as max_tokens for every assistant reply. */
  aiMaxOutputTokens: number;
  /** Hard stop on the number of assistant requests. */
  aiMaxRequests: number;
  /** Thinking/reasoning level requested for assistant replies. */
  aiReasoningLevel: AiReasoningLevel;
  /** Include hidden inputs/outputs in the report appendix (educational reveal). */
  revealHiddenAfter: boolean;
}

export const DEFAULT_CONFIG: AssessmentConfig = {
  // Coding is the default challenge kind; Debugging is the explicit alternative.
  type: 'coding',
  difficulty: 'Medium',
  language: 'cpp17',
  topic: 'mixed',
  visibleCount: 3,
  hiddenCount: 7,
  durationMin: 20,
  maxAttempts: 1,
  hintsEnabled: false,
  aiAssistanceEnabled: false,
  // The read-only reference is the main contract (the AI helps; the candidate
  // writes the code); the code-generating collaborative mode is experimental.
  aiAssistanceMode: 'reference',
  aiTokenBudget: 50_000,
  aiMaxOutputTokens: 1_024,
  aiMaxRequests: 30,
  aiReasoningLevel: 'off',
  revealHiddenAfter: false,
};

export interface LlmSettings {
  provider: 'openai' | 'anthropic' | 'stub';
  host: string;
  port: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  timeoutMs: number;
  maxTokens: number;
  temperature: number;
  reasoningEffort: string;
}

export const DEFAULT_LLM_SETTINGS: LlmSettings = {
  provider: 'stub',
  host: '',
  port: '',
  baseUrl: '',
  model: '',
  apiKey: '',
  timeoutMs: 120000,
  maxTokens: 8192,
  temperature: 0.7,
  reasoningEffort: '',
};

export interface GeneratedTestCase {
  input: string;
  expectedOutput: string;
  category: TestCategory;
}

/** The strict JSON shape the LLM must return for a clean programming challenge. */
export interface GeneratedQuestion {
  title: string;
  problemStatement: string;
  inputFormat: string;
  outputFormat: string;
  constraints: string;
  expectedBehaviour: string;
  intendedApproach: string;
  referenceSolution: string;
  visibleTestCases: GeneratedTestCase[];
  hiddenTestCases: GeneratedTestCase[];
  difficulty: Difficulty;
  topic: string;
  expectedTimeComplexity: string;
  expectedSpaceComplexity: string;
}

export interface VisibleTestResult {
  testId: number;
  passed: boolean;
  actual: string | null;
  runtimeMs: number | null;
  memKb: number | null;
  error: string | null;
}

export interface TestRunRecord {
  id: number;
  ts: number;
  kind: 'visible' | 'hidden';
  compileOk: boolean;
  compileOutput: string;
  results: VisibleTestResult[];
  durationMs: number;
  backend: string;
}

export interface HintRecord {
  index: number;
  text: string;
  ts: number;
}

export interface ScoreComponent {
  name: string;
  points: number;
  max: number;
  detail: string;
}

export interface ScoreResult {
  components: ScoreComponent[];
  total: number;
  band: string;
}

export interface AssessmentSummary {
  id: string;
  status: AssessmentStatus;
  /** The assessment kind (drives the type column in lists/history). */
  type: AssessmentType;
  title: string | null;
  difficulty: Difficulty;
  topic: string;
  createdAt: number;
  startedAt: number | null;
  deadlineAt: number | null;
  submittedAt: number | null;
  timeUsedS: number | null;
  score: number | null;
  attemptsUsed: number;
}

// ---------- performance analytics (GET /api/analytics) ----------

export interface AnalyticsSummary {
  total: number;
  /** Assessments that reached EVALUATED or REPORT_GENERATED. */
  completed: number;
  /** completed / total, 0..1. */
  completionRate: number;
  avgScore: number | null;
  avgTimeS: number | null;
  bestScore: number | null;
  /** Consecutive days (ending today or yesterday) with at least one completion. */
  streak: number;
}

/** One bucket of the by-difficulty / by-topic breakdowns. */
export interface AnalyticsGroup {
  key: string;
  count: number;
  avgScore: number | null;
  avgTimeS: number | null;
}

export interface AnalyticsTrendPoint {
  /** ISO date (YYYY-MM-DD) of the completion. */
  date: string;
  score: number | null;
  timeUsedS: number | null;
}

/** Average points earned per scoring component across completed assessments. */
export interface AnalyticsComponentAvg {
  name: string;
  avgPoints: number;
  max: number;
}

/** Hidden-test failures grouped by test category (most-missed first). */
export interface AnalyticsMissedCategory {
  category: TestCategory;
  missed: number;
  total: number;
}

export interface AnalyticsView {
  summary: AnalyticsSummary;
  byDifficulty: AnalyticsGroup[];
  byTopic: AnalyticsGroup[];
  trend: AnalyticsTrendPoint[];
  componentAverages: AnalyticsComponentAvg[];
  hintsUsed: number;
  assistantBlocked: number;
  /** Assistant replies recorded across all assessments. */
  assistantTurns: number;
  /** Sum of recorded assistant token usage (input + output; estimates included). */
  aiTokensUsed: number;
  missedCategories: AnalyticsMissedCategory[];
}

export type EventType =
  | 'assessment_started'
  | 'question_generated'
  | 'tests_materialized'
  | 'expectations_auto_repaired'
  | 'question_validation_failed'
  | 'generation_failed'
  | 'generation_retry'
  | 'generation_cancelled'
  | 'starter_loaded'
  | 'code_modified'
  | 'code_reset'
  | 'tests_run'
  | 'compile_failed'
  | 'tests_passed'
  | 'tests_failed'
  | 'submission_attempted'
  | 'submitted'
  | 'timeout_auto_submit'
  | 'hidden_evaluation_completed'
  | 'hint_requested'
  | 'assistant_turn'
  | 'assistant_request_failed'
  | 'ai_budget_initialized'
  | 'ai_budget_exhausted'
  | 'ai_request_blocked'
  | 'code_inserted_from_assistant'
  | 'report_generated'
  | 'error';

/** Per-stage state within the three-stage question-generation pipeline. */
export type GenerationStageState = 'pending' | 'running' | 'done' | 'fixing' | 'failed';

/** Overall phase of the pipeline. 'fixing' = validation failed, regenerating. */
export type GenerationPhase =
  | 'ideation'
  | 'generating'
  | 'validating'
  | 'fixing'
  | 'done'
  | 'failed';

/**
 * Live progress of the ideation → generation → validation pipeline, persisted
 * on the assessment row so the polling frontend can render per-stage status.
 */
export interface GenerationProgress {
  phase: GenerationPhase;
  /** Fix-loop iteration counter (1-based); 0 before the loop starts. */
  attempt: number;
  ideation: GenerationStageState;
  generating: GenerationStageState;
  validating: GenerationStageState;
  startedAt: number;
  updatedAt: number;
}

/**
 * Token-usage summary for one AI-assistant turn, shown in the workbench
 * indicator. `inputTokens` is the server-reported figure when available, else
 * the local estimate (flagged by `estimated`).
 */
export interface AssistantTokenUsage {
  inputTokens: number;
  outputTokens: number | null;
  /** The operation's input budget for this request. */
  inputBudget: number;
  /** True when inputTokens is an estimate (server did not report usage). */
  estimated: boolean;
  /** True when older conversation context was summarised to fit the budget. */
  summarised: boolean;
  /** True when the reply hit the output token ceiling. */
  truncated: boolean;
}

/**
 * Client-safe view of one assessment's AI budget + collaboration counters.
 * Token figures mix provider-actual and estimated values; `estimatedTurns`
 * says how many recorded turns are estimates (never presented as exact).
 */
export interface AiBudgetView {
  mode: AssistantMode;
  totalTokens: number;
  usedTokens: number;
  remainingTokens: number;
  requestsUsed: number;
  requestsMax: number;
  perResponseLimit: number;
  reasoningLevel: AiReasoningLevel;
  /**
   * False when the configured endpoint/client does not apply a reasoning
   * parameter (stub, or Anthropic-compatible via this client) — the UI warns
   * instead of silently claiming thinking is active.
   */
  reasoningApplied: boolean;
  /** Recorded assistant turns whose token figures are estimates. */
  estimatedTurns: number;
  /** Assistant replies blocked by the answer-protection guard. */
  blockedTurns: number;
  /** Assistant replies that contained at least one code block. */
  codeGeneratedTurns: number;
  /** Copy-to-editor insertions attributed to assistant messages. */
  codeInserts: number;
  /** Set once the budget or request limit is hit; blocks further requests. */
  exhausted: null | 'tokens' | 'requests';
}

/** Client-safe projection of an assessment (never contains hidden test data). */
export interface AssessmentView {
  id: string;
  status: AssessmentStatus;
  config: AssessmentConfig;
  createdAt: number;
  startedAt: number | null;
  deadlineAt: number | null;
  serverNow: number;
  timeRemainingMs: number | null;
  attemptsUsed: number;
  maxAttempts: number;
  canRevise: boolean;
  canFinish: boolean;
  question: {
    title: string;
    statement: string;
    inputFormat: string;
    outputFormat: string;
    constraints: string;
    expectedBehaviour: string;
    topic: string;
    difficulty: Difficulty;
    timeComplexity: string;
    spaceComplexity: string;
    starterCode: string;
    visibleCount: number;
    hiddenCount: number;
    examples: { input: string; expectedOutput: string }[];
  } | null;
  workingCode: string | null;
  finalCode: string | null;
  visibleTestsMeta: { testId: number; input: string; expectedOutput: string }[];
  visibleRuns: {
    id: number;
    ts: number;
    compileOk: boolean;
    compileOutput: string;
    durationMs: number;
    results: VisibleTestResult[];
  }[];
  hints: { enabled: boolean; revealed: HintRecord[]; max: number };
  /** AI budget + collaboration counters; null when AI assistance is off. */
  aiBudget: AiBudgetView | null;
  hiddenSummary: {
    passed: number;
    total: number;
    failureCategories: { category: TestCategory; failed: number; total: number }[];
  } | null;
  score: ScoreResult | null;
  reportReady: boolean;
  revealHidden: boolean;
  sandbox: { backend: string | null; tier: string | null };
  lastError: string | null;
  /** Live three-stage generation progress; null when not generating. */
  generationProgress: GenerationProgress | null;
  events: { id: number; ts: number; type: EventType; payload: Record<string, unknown> }[];
}