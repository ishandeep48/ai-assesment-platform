import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AssessmentConfig } from '../../shared/types.js';

// Isolated temp DB, created before db.js is loaded (DATA_DIR is read at import).
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dap-cancel-'));
process.env.DAP_DATA_DIR = tmpDir;

const { initDb, closeDb, getDb } = await import('../../server/db.js');
const { seedSettingsFromEnv } = await import('../../server/settings.js');
const sandboxMod = await import('../../server/sandbox/index.js');
const { createAssessment, cancelGeneration, retryGeneration, getAssessmentRow } =
  await import('../../server/assessments.js');
const { getEvents } = await import('../../server/events.js');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

initDb();
seedSettingsFromEnv(); // LLM_PROVIDER unset -> stub provider

const hasSandbox = !!(await sandboxMod.probeBackends()).active;

const config: AssessmentConfig = {
  type: 'coding',
  difficulty: 'Easy',
  language: 'cpp17',
  topic: 'Arrays',
  visibleCount: 3,
  hiddenCount: 7,
  durationMin: 20,
  maxAttempts: 1,
  hintsEnabled: false,
  aiAssistanceEnabled: false,
  aiAssistanceMode: 'collaborative',
  aiTokenBudget: 50_000,
  aiMaxOutputTokens: 1_024,
  aiMaxRequests: 30,
  aiReasoningLevel: 'off',
  revealHiddenAfter: false,
};

afterAll(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('generation cancellation', () => {
  it('cancels an in-flight generation, lands in CANCELLED and stays there', async () => {
    const id = createAssessment(config);
    // createAssessment runs generation synchronously up to its first await, so a
    // synchronous cancel here always catches it mid-flight.
    cancelGeneration(id);
    expect(getAssessmentRow(id)?.status).toBe('CANCELLED');
    expect(getEvents(id).some((e) => e.type === 'generation_cancelled')).toBe(true);

    // Let the (stub) generation settle; the abort must stop it from overwriting
    // CANCELLED with READY or IDLE.
    await sleep(1500);
    expect(getAssessmentRow(id)?.status).toBe('CANCELLED');
    // A cancelled generation must not leave an orphaned question behind (it would
    // otherwise pollute the dedupe guard for future generations).
    const qRow = getDb()
      .prepare('SELECT COUNT(*) AS c FROM questions WHERE assessment_id = ?')
      .get(id) as { c: number | bigint } | undefined;
    expect(Number(qRow?.c ?? 0)).toBe(0);
  });

  it('rejects cancelling an assessment that is not generating', () => {
    const id = createAssessment(config);
    cancelGeneration(id); // -> CANCELLED
    expect(() => cancelGeneration(id)).toThrow(/currently generating/i);
  });

  it.skipIf(!hasSandbox)('retries a cancelled assessment back to READY', async () => {
    // Seed a CANCELLED row directly (the cancel path is covered above) so the
    // retry is deterministic and free of in-flight-generation races. Medium so
    // the stub fixture differs from the Easy question tests 1-2 already seeded —
    // the dedupe guard would otherwise reject an identical regeneration.
    const id = 'cancelled-retry';
    const mediumConfig: AssessmentConfig = { ...config, difficulty: 'Medium', topic: 'Strings' };
    getDb()
      .prepare(
        `INSERT INTO assessments (id, status, config_json, created_at, status_history_json, attempts_used)
         VALUES (?, 'CANCELLED', ?, ?, '[]', 0)`,
      )
      .run(id, JSON.stringify(mediumConfig), Date.now());

    await retryGeneration(id); // awaits the full stub generation + validation
    const row = getAssessmentRow(id);
    expect(row?.status, `last_error: ${row?.last_error}`).toBe('READY');
  });
});