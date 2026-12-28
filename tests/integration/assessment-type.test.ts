import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Isolated DB; dedupe off so the debugging and coding fixtures (which share a
// base problem) can both be generated in this one file.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dap-atype-'));
process.env.DAP_DATA_DIR = tmpDir;
process.env.DAP_DISABLE_DEDUPE = '1';

const { initDb, closeDb } = await import('../../server/db.js');
const { seedSettingsFromEnv } = await import('../../server/settings.js');
const sandboxMod = await import('../../server/sandbox/index.js');
const {
  createAssessment,
  startAssessment,
  saveCode,
  submitAssessment,
  getAssessmentView,
  getAssessmentRow,
  getQuestionRow,
  requestHint,
  listAssessments,
  getReport,
} = await import('../../server/assessments.js');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

initDb();
seedSettingsFromEnv(); // LLM_PROVIDER unset -> stub provider
const sandboxStatus = await sandboxMod.probeBackends();
const hasSandbox = !!sandboxStatus.active;

async function waitReady(id: string) {
  const deadline = Date.now() + 90_000;
  let row = getAssessmentRow(id);
  while (Date.now() < deadline && row?.status !== 'READY') {
    if (row?.status === 'IDLE' && row.last_error) {
      throw new Error(`generation failed: ${row.last_error}`);
    }
    await sleep(400);
    row = getAssessmentRow(id);
  }
  if (row?.status !== 'READY') throw new Error('generation did not reach READY in time');
  return row;
}

describe.skipIf(!hasSandbox)('assessment type: debugging vs coding', () => {
  afterAll(() => {
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('debugging: buggy starter stored + seeded into the editor, bug-trace hints, Debugging report', async () => {
    const id = createAssessment({
      type: 'debugging',
      difficulty: 'Easy',
      visibleCount: 2,
      hiddenCount: 6,
      durationMin: 20,
      hintsEnabled: true,
    });
    const row = await waitReady(id);
    expect(row?.type).toBe('debugging');

    // The stored question carries the buggy starter + the post-assessment explanations.
    const q = getQuestionRow(row!.question_id!);
    expect(q!.starter_code.trim().length).toBeGreaterThan(0);
    const explanations = JSON.parse(q!.bug_explanations_json) as unknown[];
    expect(explanations.length).toBeGreaterThan(0);

    // The client view reports the type; starting seeds the editor with the starter.
    expect(getAssessmentView(id).config.type).toBe('debugging');
    startAssessment(id);
    expect(getAssessmentView(id).workingCode).toBe(q!.starter_code);

    // Hint 0 traces the bug (the program compiles, so the defect is logical).
    const h1 = requestHint(id);
    expect(h1.text).toMatch(/logical|failing visible test/i);

    // Submit the buggy starter — it is evaluated and the report is Debugging-flavoured.
    const sub = await submitAssessment(id);
    expect(['EVALUATED', 'REPORT_GENERATED']).toContain(sub.status);
    const report = getReport(id)!;
    expect(report.markdown).toContain('Debugging — fix a planted-bug starter');
    expect(report.markdown).toContain('BUGGY STARTER');
    expect(report.markdown).toContain('DEBUGGING question');
  });

  it('coding: clean question, empty editor, approach hints, Coding report', async () => {
    const id = createAssessment({
      type: 'coding',
      difficulty: 'Easy',
      visibleCount: 2,
      hiddenCount: 6,
      durationMin: 20,
      hintsEnabled: true,
    });
    const row = await waitReady(id);
    expect(row?.type).toBe('coding');

    const q = getQuestionRow(row!.question_id!);
    expect(q!.starter_code).toBe('');
    expect(q!.bug_explanations_json).toBe('[]');

    startAssessment(id);
    expect(getAssessmentView(id).workingCode).toBe('');

    // Hint 0 nudges toward understanding the problem (no bug to trace).
    const h1 = requestHint(id);
    expect(h1.text).toMatch(/restate the problem|edge cases/i);

    // Solve with the reference, then submit — the report is Coding-flavoured.
    saveCode(id, q!.reference_code);
    const sub = await submitAssessment(id);
    expect(['EVALUATED', 'REPORT_GENERATED']).toContain(sub.status);
    const report = getReport(id)!;
    expect(report.markdown).toContain('Coding — write the solution from scratch');
    expect(report.markdown).toContain('started EMPTY');
    expect(report.markdown).toContain('CODING question');
  });

  it('listAssessments exposes the type for the dashboard / history column', () => {
    const list = listAssessments();
    expect(list.length).toBeGreaterThanOrEqual(2);
    expect(list.every((a) => a.type === 'debugging' || a.type === 'coding')).toBe(true);
    expect(list.some((a) => a.type === 'debugging')).toBe(true);
    expect(list.some((a) => a.type === 'coding')).toBe(true);
  });
});