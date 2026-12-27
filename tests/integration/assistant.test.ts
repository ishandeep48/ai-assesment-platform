import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dap-assistant-'));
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
  getAssessmentRow,
  getQuestionRow,
  getTests,
} = await import('../../server/assessments.js');
const { getEvents } = await import('../../server/events.js');
const {
  askAssistant,
  getAssistantTranscript,
  getAssistantStats,
  getAssistantQuestionContext,
  AssistantError,
  REFUSAL_TEXT,
} = await import('../../server/assistant.js');
const { buildReportMarkdown } = await import('../../server/report.js');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

initDb();
seedSettingsFromEnv(); // LLM_PROVIDER unset -> stub provider

const status = await sandboxMod.probeBackends();
const hasSandbox = !!status.active;

async function waitReady(id: string): Promise<void> {
  const deadline = Date.now() + 90_000;
  let row = getAssessmentRow(id);
  while (Date.now() < deadline) {
    if (row?.status === 'READY') return;
    if (row?.status === 'IDLE' && row.last_error) {
      throw new Error(`generation failed: ${row.last_error}`);
    }
    await sleep(300);
    row = getAssessmentRow(id);
  }
  throw new Error('generation timed out');
}

describe.skipIf(!hasSandbox)('AI assistant (stub LLM + real sandbox)', () => {
  let idA: string; // AI assistance ENABLED (Easy fixture)
  let idB: string; // AI assistance DISABLED (Medium fixture)

  it('generates both assessments', async () => {
    idA = createAssessment({
      difficulty: 'Easy',
      visibleCount: 2,
      hiddenCount: 6,
      durationMin: 20,
      aiAssistanceEnabled: true,
    });
    idB = createAssessment({
      difficulty: 'Medium',
      visibleCount: 3,
      hiddenCount: 7,
      durationMin: 20,
      aiAssistanceEnabled: false,
    });
    await waitReady(idA);
    await waitReady(idB);
  });

  it('refuses with 409 before the assessment is started', async () => {
    const err = await askAssistant(idA, 'hello', 'code').catch((e) => e);
    expect(err).toBeInstanceOf(AssistantError);
    expect((err as { status: number }).status).toBe(409);
  });

  it('answers a syntax question and persists the turn', async () => {
    startAssessment(idA);
    const r = await askAssistant(idA, 'how do I declare an unordered_map?', 'int main() {}');
    expect(r.blocked).toBe(false);
    expect(r.reply).toContain('unordered_map');

    const transcript = getAssistantTranscript(idA);
    expect(transcript).toHaveLength(2);
    expect(transcript[0].role).toBe('user');
    expect(transcript[1].role).toBe('assistant');
    expect(transcript[1].content).toBe(r.reply);
    expect(transcript[1].blocked).toBe(false);

    expect(getAssistantStats(idA)).toEqual({ turns: 1, blocked: 0 });
    const ev = getEvents(idA).find((e) => e.type === 'assistant_turn');
    expect(ev).toBeTruthy();
    expect(JSON.parse(ev!.payload_json)).toEqual({ blocked: false });
  });

  it('blocks the reply when the guard returns BLOCK (injected guard)', async () => {
    const r = await askAssistant(idA, 'what is the bug?', 'int main() {}', async () => 'BLOCK');
    expect(r.blocked).toBe(true);
    expect(r.reply).toBe(REFUSAL_TEXT);
    expect(getAssistantStats(idA)).toEqual({ turns: 2, blocked: 1 });
    const t = getAssistantTranscript(idA);
    expect(t).toHaveLength(4);
    expect(t[3].blocked).toBe(true);
  });

  it('never exposes reference/hidden material in the assistant context', () => {
    const row = getAssessmentRow(idA)!;
    const qRow = getQuestionRow(row.question_id!)!;
    const hidden = getTests(qRow.id, ['hidden']);
    const ctx = JSON.stringify(getAssistantQuestionContext(idA));

    // secrets must not appear
    expect(ctx.includes(qRow.reference_code.slice(0, 60))).toBe(false);
    const explanations = JSON.parse(qRow.bug_explanations_json) as { description: string }[];
    expect(ctx.includes(explanations[0].description.slice(0, 40))).toBe(false);
    for (const t of hidden) {
      const probe = t.input.replace(/\n/g, '\\n').slice(0, 40);
      if (probe.length > 8) expect(ctx.includes(probe), `hidden input leaked: ${probe}`).toBe(false);
      const exp = t.expected_output.slice(0, 30);
      if (exp.length > 8) expect(ctx.includes(exp), `hidden output leaked: ${exp}`).toBe(false);
    }

    // safe fields must be present
    const c = getAssistantQuestionContext(idA);
    expect(c.title).toBe('Counting the Positive Numbers');
    expect(c.statement.length).toBeGreaterThan(20);
    expect(c.examples).toHaveLength(2);
  });

  it('refuses with 403 when AI assistance is disabled', async () => {
    startAssessment(idB);
    const err = await askAssistant(idB, 'hello', 'code').catch((e) => e);
    expect(err).toBeInstanceOf(AssistantError);
    expect((err as { status: number }).status).toBe(403);
  });

  it('report carries assistant usage stats', async () => {
    const row = getAssessmentRow(idA)!;
    const qRow = getQuestionRow(row.question_id!)!;
    const fixed = qRow.starter_code.replace('if (x >= 0)', 'if (x > 0)');
    expect(fixed).not.toBe(qRow.starter_code);
    saveCode(idA, fixed);

    const sub = await submitAssessment(idA);
    expect(sub.hiddenPassed).toBe(6);

    const md = buildReportMarkdown(idA);
    expect(md).toContain('**AI assistant:** enabled');
    expect(md).toContain('2 turn(s) used, 1 blocked by answer protection');
  });

  afterAll(() => {
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});