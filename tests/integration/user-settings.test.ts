import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dap-user-settings-'));
process.env.DAP_DATA_DIR = tmpDir;

const { initDb, closeDb } = await import('../../server/db.js');
const auth = await import('../../server/auth.js');
const {
  getLlmSettings,
  updateLlmSettings,
  getAppSettings,
  updateAppSettings,
  publicLlmSettings,
} = await import('../../server/settings.js');

initDb();

afterAll(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('per-user LLM settings', () => {
  it('falls back to the instance default when a user has no override', () => {
    const u = auth.registerUser('nolm', 'password123');
    expect(getLlmSettings(u.id)).toEqual(getLlmSettings());
  });

  it('a user override wins for that user and leaves others untouched', () => {
    const a = auth.registerUser('lm-a', 'password123');
    const b = auth.registerUser('lm-b', 'password123');
    const before = getLlmSettings();

    updateLlmSettings(a.id, { baseUrl: 'http://a.example:1234/v1', model: 'model-a' });

    const aView = getLlmSettings(a.id);
    expect(aView.baseUrl).toBe('http://a.example:1234/v1');
    expect(aView.model).toBe('model-a');

    // User B and the instance default are unaffected by A's override.
    expect(getLlmSettings(b.id).baseUrl).toBe(before.baseUrl);
    expect(getLlmSettings().baseUrl).toBe(before.baseUrl);
  });

  it('masks the API key in the frontend view', () => {
    const a = auth.registerUser('lm-key', 'password123');
    updateLlmSettings(a.id, { apiKey: 'secret-key' });
    const view = publicLlmSettings(getLlmSettings(a.id));
    expect(view.apiKeySet).toBe(true);
    expect('apiKey' in view).toBe(false);
  });
});

describe('per-user app settings', () => {
  it('a user override wins for that user only', () => {
    const a = auth.registerUser('app-a', 'password123');
    const b = auth.registerUser('app-b', 'password123');
    expect(getAppSettings().hintPenaltyEach).toBe(5);

    updateAppSettings(a.id, { hintPenaltyEach: 12, defaultAiAssistance: true });

    const aView = getAppSettings(a.id);
    expect(aView.hintPenaltyEach).toBe(12);
    expect(aView.defaultAiAssistance).toBe(true);

    expect(getAppSettings(b.id).hintPenaltyEach).toBe(5);
    expect(getAppSettings().hintPenaltyEach).toBe(5);
  });
});