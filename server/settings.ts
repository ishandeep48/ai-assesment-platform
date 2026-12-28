import { getDb, queryOne } from './db.js';
import { DEFAULT_LLM_SETTINGS } from '../shared/types.js';
import type { AssistantMode, LlmSettings } from '../shared/types.js';
import { parseLlmSettings } from '../shared/schemas.js';

const LLM_KEY = 'llm';
const APP_KEY = 'app';

export interface AppSettings {
  hintPenaltyEach: number;
  /** Pre-selected AI-assistance toggle on the New assessment page. */
  defaultAiAssistance: boolean;
  /** Pre-selected assistant contract mode on the New assessment page. */
  defaultAiAssistanceMode: AssistantMode;
  /** Pre-selected educational-reveal toggle on the New assessment page. */
  defaultRevealHiddenAfter: boolean;
}

const DEFAULT_APP: AppSettings = {
  hintPenaltyEach: 5,
  defaultAiAssistance: false,
  // Read-only reference is the main contract; collaborative is experimental.
  defaultAiAssistanceMode: 'reference',
  defaultRevealHiddenAfter: false,
};

function readJson<T>(key: string, fallback: T): T {
  const row = queryOne<{ value: string }>('SELECT value FROM settings WHERE key = ?', key);
  if (!row) return fallback;
  try {
    return { ...fallback, ...JSON.parse(row.value) };
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  getDb()
    .prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    )
    .run(key, JSON.stringify(value));
}

/** Seed settings from environment once (DB is the source of truth afterwards). */
export function seedSettingsFromEnv(): void {
  const db = getDb();
  const hasLlm = db.prepare('SELECT 1 FROM settings WHERE key = ?').get(LLM_KEY);
  if (!hasLlm) {
    const env: LlmSettings = {
      ...DEFAULT_LLM_SETTINGS,
      provider: (process.env.LLM_PROVIDER as LlmSettings['provider']) || DEFAULT_LLM_SETTINGS.provider,
      host: process.env.LLM_HOST || '',
      port: process.env.LLM_PORT || '',
      baseUrl: process.env.LLM_BASE_URL || '',
      model: process.env.LLM_MODEL || '',
      apiKey: process.env.LLM_API_KEY || '',
      timeoutMs: intEnv('LLM_TIMEOUT_MS', DEFAULT_LLM_SETTINGS.timeoutMs),
      maxTokens: intEnv('LLM_MAX_TOKENS', DEFAULT_LLM_SETTINGS.maxTokens),
      temperature: floatEnv('LLM_TEMPERATURE', DEFAULT_LLM_SETTINGS.temperature),
      reasoningEffort: process.env.LLM_REASONING_EFFORT || '',
    };
    writeJson(LLM_KEY, parseLlmSettings(env));
  }
  const hasApp = db.prepare('SELECT 1 FROM settings WHERE key = ?').get(APP_KEY);
  if (!hasApp) writeJson(APP_KEY, DEFAULT_APP);
}

function intEnv(name: string, fallback: number): number {
  const v = parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(v) ? v : fallback;
}
function floatEnv(name: string, fallback: number): number {
  const v = parseFloat(process.env[name] ?? '');
  return Number.isFinite(v) ? v : fallback;
}

export function getLlmSettings(): LlmSettings {
  return parseLlmSettings(readJson<Partial<LlmSettings>>(LLM_KEY, DEFAULT_LLM_SETTINGS));
}

export function updateLlmSettings(patch: Partial<LlmSettings>): LlmSettings {
  const merged = { ...getLlmSettings(), ...patch };
  const parsed = parseLlmSettings(merged);
  writeJson(LLM_KEY, parsed);
  return parsed;
}

/** Frontend-safe view: API key reduced to a boolean. */
export function publicLlmSettings(s: LlmSettings) {
  const { apiKey, ...rest } = s;
  return { ...rest, apiKeySet: apiKey.length > 0 };
}

export function getAppSettings(): AppSettings {
  return readJson<AppSettings>(APP_KEY, DEFAULT_APP);
}

export function updateAppSettings(patch: Partial<AppSettings>): AppSettings {
  const merged = { ...getAppSettings(), ...patch };
  writeJson(APP_KEY, merged);
  return merged;
}