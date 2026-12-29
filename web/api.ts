import type {
  AnalyticsView,
  AssessmentConfig,
  AssessmentSummary,
  AssessmentView,
  AssistantTokenUsage,
  AiBudgetView,
  HintRecord,
  ScoreResult,
  VisibleTestResult,
} from '@shared/types';
import type { PublicLlmSettings } from '@shared/schemas';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly details?: string[],
    readonly instructions?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface AuthUserView {
  id: string;
  username: string;
  displayName: string;
  role: 'admin' | 'user';
  createdAt: number;
}

async function http<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
    ...init,
  });
  const text = await res.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!res.ok) {
    const b = body as { error?: string; details?: unknown; instructions?: string } | string;
    if (typeof b === 'string') {
      throw new ApiError(b.slice(0, 300) || `HTTP ${res.status}`, res.status);
    }
    // Never trust the wire shape: a non-array details (older servers sent a
    // string) used to crash the error banner and blank the page.
    const details = Array.isArray(b?.details)
      ? (b.details as string[])
      : b?.details != null
        ? [String(b.details)]
        : undefined;
    throw new ApiError(b?.error ?? `HTTP ${res.status}`, res.status, details, b?.instructions);
  }
  return body as T;
}

export interface SandboxStatusView {
  active: string | null;
  tier: string | null;
  description: string;
  probedAt: number | null;
  forced: string | null;
  insecureEnabled: boolean;
  docker: { available: boolean; detail: string };
  bwrap: { available: boolean; detail: string };
  lastError: string | null;
}

export interface SettingsView {
  llm: PublicLlmSettings;
  app: {
    hintPenaltyEach: number;
    defaultAiAssistance: boolean;
    defaultAiAssistanceMode: 'reference' | 'collaborative';
    defaultRevealHiddenAfter: boolean;
  };
}

export interface RunOutcomeView {
  compileOk: boolean;
  compileOutput: string;
  results: VisibleTestResult[];
  durationMs: number;
  backend: string;
  runId: number | null;
}

export interface SubmitOutcomeView {
  hiddenPassed: number;
  hiddenTotal: number;
  failureCategories: { category: string; failed: number; total: number }[];
  score: ScoreResult;
  status: string;
  canRevise: boolean;
}

export interface AssistantMessage {
  id: number;
  ts: number;
  role: 'user' | 'assistant';
  content: string;
  blocked: boolean;
  /** Per-turn token figures (assistant rows); estimates are flagged. */
  inputTokens: number | null;
  outputTokens: number | null;
  tokensEstimated: boolean;
  model: string;
  durationMs: number | null;
  codeGenerated: boolean;
  copiedToEditor: boolean;
}

export const api = {
  // --- auth ---
  register: (username: string, password: string, displayName?: string) =>
    http<{ user: AuthUserView }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username, password, displayName }),
    }),
  login: (username: string, password: string) =>
    http<{ user: AuthUserView }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  logout: () => http<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  me: () => http<{ user: AuthUserView }>('/api/auth/me'),
  updateProfile: (displayName: string) =>
    http<{ user: AuthUserView }>('/api/auth/profile', {
      method: 'PUT',
      body: JSON.stringify({ displayName }),
    }),

  health: () => http<{ ok: boolean; sandbox: SandboxStatusView }>('/api/health'),
  topics: () => http<Record<string, string[]>>('/api/topics'),

  getSettings: () => http<SettingsView>('/api/settings'),
  putSettings: (patch: { llm?: Record<string, unknown>; app?: Record<string, unknown> }) =>
    http<SettingsView>('/api/settings', { method: 'PUT', body: JSON.stringify(patch) }),
  testConnection: (body?: Record<string, unknown>) =>
    http<{ ok: boolean; latencyMs?: number; detail?: string; error?: string; kind?: string }>(
      '/api/settings/test-connection',
      { method: 'POST', body: JSON.stringify(body ?? {}) },
    ),
  detectModels: (body?: Record<string, unknown>) =>
    http<{ models: string[] }>('/api/settings/detect-models', {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }),

  clearAccountData: () => http<{ deleted: number }>('/api/account/data', { method: 'DELETE' }),

  sandboxStatus: () => http<SandboxStatusView>('/api/sandbox/status'),
  reprobeSandbox: () => http<SandboxStatusView>('/api/sandbox/reprobe', { method: 'POST' }),

  createAssessment: (config: Partial<AssessmentConfig>) =>
    http<{ id: string }>('/api/assessments', { method: 'POST', body: JSON.stringify(config) }),
  listAssessments: () => http<AssessmentSummary[]>('/api/assessments'),
  getActive: () => http<{ id: string | null }>('/api/assessments/active'),
  getAssessment: (id: string) => http<AssessmentView>(`/api/assessments/${id}`),
  start: (id: string) => http<AssessmentView>(`/api/assessments/${id}/start`, { method: 'POST' }),
  saveCode: (id: string, code: string) =>
    http<{ ok: boolean }>(`/api/assessments/${id}/code`, {
      method: 'PUT',
      body: JSON.stringify({ code }),
    }),
  reset: (id: string) => http<AssessmentView>(`/api/assessments/${id}/reset`, { method: 'POST' }),
  runTests: (id: string) => http<RunOutcomeView>(`/api/assessments/${id}/run-tests`, { method: 'POST' }),
  submit: (id: string) => http<SubmitOutcomeView>(`/api/assessments/${id}/submit`, { method: 'POST' }),
  finish: (id: string) => http<AssessmentView>(`/api/assessments/${id}/finish`, { method: 'POST' }),
  hint: (id: string) => http<HintRecord>(`/api/assessments/${id}/hints`, { method: 'POST' }),
  assistantHistory: (id: string) =>
    http<{ messages: AssistantMessage[] }>(`/api/assessments/${id}/assistant`),
  assistantAsk: (
    id: string,
    message: string,
    code: string,
  ) =>
    http<{
      reply: string;
      blocked: boolean;
      usage: AssistantTokenUsage | null;
      messageId: number;
      budget: AiBudgetView;
    }>(`/api/assessments/${id}/assistant`, {
      method: 'POST',
      body: JSON.stringify({ message, code }),
    }),
  /** Attribute an explicit copy-to-editor insertion to an assistant message. */
  assistantInsert: (id: string, assistantMessageId: number) =>
    http<{ ok: boolean }>(`/api/assessments/${id}/assistant/insert`, {
      method: 'POST',
      body: JSON.stringify({ assistantMessageId }),
    }),
  retryGeneration: (id: string) =>
    http<{ started: boolean }>(`/api/assessments/${id}/retry-generation`, { method: 'POST' }),
  cancelGeneration: (id: string) =>
    http<{ ok: boolean }>(`/api/assessments/${id}/cancel`, { method: 'POST' }),
  reportUrl: (id: string) => `/api/assessments/${id}/report`,
  analytics: () => http<AnalyticsView>('/api/analytics'),
};

export function fmtTime(ms: number | null): string {
  if (ms == null) return '--:--';
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const p = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${p(m)}:${p(sec)}` : `${p(m)}:${p(sec)}`;
}

export function fmtTokens(n: number): string {
  if (n >= 100_000) return `${Math.round(n / 1000)}k`;
  if (n >= 10_000) return `${(n / 1000).toFixed(0)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

export function fmtDate(ts: number | null): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleString();
}