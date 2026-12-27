import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dap-account-'));
process.env.DAP_DATA_DIR = tmpDir;
process.env.DAP_DISABLE_DEDUPE = '1';

const { initDb, closeDb, queryOne } = await import('../../server/db.js');
const { seedSettingsFromEnv } = await import('../../server/settings.js');
const sandboxMod = await import('../../server/sandbox/index.js');
const {
  createAssessment,
  startAssessment,
  runVisibleTestsAsync,
  clearAccountData,
  listAssessments,
  getAssessmentRow,
} = await import('../../server/assessments.js');
const { askAssistant } = await import('../../server/assistant.js');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

initDb();
seedSettingsFromEnv(); // LLM_PROVIDER unset -> stub provider

const status = await sandboxMod.probeBackends();
const hasSandbox = !!status.active;

async function waitReady(id: string): Promise<void> {
  const deadline = Date.now() + 90_000;
  for (;;) {
    const row = getAssessmentRow(id);
    if (row?.status === 'READY') return;
    if (row?.status === 'IDLE' && row.last_error) {
      throw new Error(`generation failed: ${row.last_error}`);
    }
    if (Date.now() > deadline) throw new Error('generation timed out');
    await sleep(300);
  }
}

const count = (table: string) =>
  Number(queryOne<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)?.n ?? -1);

describe.skipIf(!hasSandbox)('clear account data (stub LLM + real sandbox)', () => {
  it('wipes assessments and everything cascading, keeps settings', async () => {
    const id = createAssessment({
      difficulty: 'Easy',
      visibleCount: 2,
      hiddenCount: 6,
      durationMin: 20,
      aiAssistanceEnabled: true,
    });
    await waitReady(id);

    // Populate every cascade branch: runs + events (test run), assistant chat.
    startAssessment(id);
    await runVisibleTestsAsync(id);
    await askAssistant(id, 'how do I declare an unordered_map?', 'int main() {}');
    expect(count('assistant_messages')).toBe(2);

    const deleted = clearAccountData();
    expect(deleted).toBe(1);

    for (const table of [
      'assessments',
      'questions',
      'tests',
      'events',
      'code_snapshots',
      'test_runs',
      'assistant_messages',
    ]) {
      expect(count(table), `${table} rows after clear`).toBe(0);
    }
    expect(listAssessments()).toEqual([]);

    // Platform configuration survives: it is not account data.
    expect(queryOne("SELECT value FROM settings WHERE key = 'app'")).toBeTruthy();
    expect(queryOne("SELECT value FROM settings WHERE key = 'llm'")).toBeTruthy();
  });

  it('is a no-op on an empty database', () => {
    expect(clearAccountData()).toBe(0);
  });

  afterAll(() => {
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});