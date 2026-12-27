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
  /** Include hidden inputs/outputs in the report appendix (educational reveal). */
  revealHiddenAfter: boolean;
}

export const DEFAULT_CONFIG: AssessmentConfig = {
  difficulty: 'Medium',
  language: 'cpp17',
  topic: 'mixed',
  visibleCount: 3,
  hiddenCount: 7,
  durationMin: 20,
  maxAttempts: 1,
  hintsEnabled: false,
  aiAssistanceEnabled: false,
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

/** The strict 17-field JSON shape the LLM must return. */
export interface GeneratedQuestion {
  title: string;
  problemStatement: string;
  inputFormat: string;
  outputFormat: string;
  constraints: string;
  expectedBehaviour: string;
  buggyStarterCode: string;
  intendedApproach: string;
  referenceSolution: string;
  visibleTestCases: GeneratedTestCase[];
  hiddenTestCases: GeneratedTestCase[];
  bugExplanations: { description: string; fix: string }[];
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
  missedCategories: AnalyticsMissedCategory[];
}

export type EventType =
  | 'assessment_started'
  | 'question_generated'
  | 'hidden_expectations_auto_repaired'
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