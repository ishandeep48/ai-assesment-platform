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
  recordAssistantCodeInsert,
  AssistantError,
  REFUSAL_TEXT,
} = await import('../../server/assistant.js');
const { getAssessmentView } = await import('../../server/assessments.js');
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
  let idA: string; // AI ENABLED, reference contract (regression baseline)
  let idB: string; // AI assistance DISABLED (Medium fixture)
  let idC: string; // AI ENABLED, collaborative contract, tiny request cap
  let idD: string; // AI ENABLED, collaborative contract, tiny token budget

  it('generates all assessments', async () => {
    idA = createAssessment({
      difficulty: 'Easy',
      visibleCount: 2,
      hiddenCount: 6,
      durationMin: 20,
      aiAssistanceEnabled: true,
      aiAssistanceMode: 'reference',
    });
    idB = createAssessment({
      difficulty: 'Medium',
      visibleCount: 3,
      hiddenCount: 7,
      durationMin: 20,
      aiAssistanceEnabled: false,
    });
    idC = createAssessment({
      difficulty: 'Easy',
      visibleCount: 2,
      hiddenCount: 6,
      durationMin: 20,
      aiAssistanceEnabled: true,
      aiAssistanceMode: 'collaborative',
      aiMaxRequests: 2,
      aiReasoningLevel: 'low',
    });
    idD = createAssessment({
      difficulty: 'Easy',
      visibleCount: 2,
      hiddenCount: 6,
      durationMin: 20,
      aiAssistanceEnabled: true,
      aiAssistanceMode: 'collaborative',
      aiTokenBudget: 1_000,
      aiMaxRequests: 10,
    });
    await waitReady(idA);
    await waitReady(idB);
    await waitReady(idC);
    await waitReady(idD);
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
    // the intended approach is private evaluation material too — it must never
    // reach the assistant context (clean problems carry no bug explanations)
    expect(ctx.includes(qRow.intended_approach.slice(0, 40))).toBe(false);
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

  it('records the budget initialisation event at start (and only with AI on)', () => {
    const evA = getEvents(idA).find((e) => e.type === 'ai_budget_initialized');
    expect(evA).toBeTruthy();
    const p = JSON.parse(evA!.payload_json) as Record<string, unknown>;
    expect(p.mode).toBe('reference');
    expect(p.tokenBudget).toBe(50_000);
    expect(p.maxRequests).toBe(30);
    expect(getEvents(idB).some((e) => e.type === 'ai_budget_initialized')).toBe(false);
  });

  it('hard-stops at the maximum number of AI requests and preserves the conversation', async () => {
    startAssessment(idC);
    await askAssistant(idC, 'first question', 'int main() {}');
    await askAssistant(idC, 'second question', 'int main() {}');
    // after the 2nd turn the request cap (2) is reached -> exhausted
    const exEv = getEvents(idC).find((e) => e.type === 'ai_budget_exhausted');
    expect(exEv).toBeTruthy();
    expect(JSON.parse(exEv!.payload_json).reason).toBe('requests');

    const err = await askAssistant(idC, 'third question', 'int main() {}').catch((e) => e);
    expect(err).toBeInstanceOf(AssistantError);
    expect((err as { status: number }).status).toBe(409);
    expect((err as Error).message).toMatch(/maximum number of AI requests/i);
    // the blocked attempt is recorded, the conversation is preserved
    expect(getEvents(idC).some((e) => e.type === 'ai_request_blocked')).toBe(true);
    expect(getAssistantTranscript(idC)).toHaveLength(4);
    // independent work stays possible after exhaustion
    saveCode(idC, 'int main() { return 0; }');
    expect(getAssessmentRow(idC)!.working_code).toBe('int main() { return 0; }');

    // honest reasoning reporting: the stub provider does not apply a reasoning
    // parameter, so the view must say so (the UI warns instead of claiming it)
    const view = getAssessmentView(idC);
    expect(view.aiBudget?.reasoningLevel).toBe('low');
    expect(view.aiBudget?.reasoningApplied).toBe(false);
  });

  it('exhausts a small token budget, blocks further requests, and labels estimates', async () => {
    startAssessment(idD);
    let blocked = false;
    for (let i = 0; i < 8 && !blocked; i++) {
      try {
        await askAssistant(idD, `question ${i}`, 'int main() {}');
      } catch (e) {
        expect(e).toBeInstanceOf(AssistantError);
        expect((e as { status: number }).status).toBe(409);
        blocked = true;
      }
    }
    // the 1,000-token budget cannot survive 8 stub turns
    expect(blocked).toBe(true);
    const exEv = getEvents(idD).find((e) => e.type === 'ai_budget_exhausted');
    expect(exEv).toBeTruthy();
    expect(JSON.parse(exEv!.payload_json).reason).toBe('tokens');

    const view = getAssessmentView(idD);
    expect(view.aiBudget?.exhausted).toBe('tokens');
    expect(view.aiBudget?.usedTokens).toBeGreaterThanOrEqual(1_000);
    expect(view.aiBudget?.remainingTokens).toBe(0);

    // per-message usage logging: stub turns are estimates, clearly flagged
    const t = getAssistantTranscript(idD);
    const assistantRows = t.filter((m) => m.role === 'assistant');
    expect(assistantRows.length).toBeGreaterThan(0);
    for (const m of assistantRows) {
      expect(m.tokensEstimated).toBe(true);
      expect(m.inputTokens).toBeGreaterThan(0);
      expect(m.model).toBe('stub');
    }
    // the stub reply contains a code block -> flagged as code-generating
    expect(assistantRows.some((m) => m.codeGenerated)).toBe(true);
  });

  it('attributes copy-to-editor insertions to the assistant message', () => {
    const t = getAssistantTranscript(idD);
    const assistantMsg = t.find((m) => m.role === 'assistant')!;
    recordAssistantCodeInsert(idD, assistantMsg.id);
    const t2 = getAssistantTranscript(idD);
    expect(t2.find((m) => m.id === assistantMsg.id)?.copiedToEditor).toBe(true);
    expect(
      getEvents(idD).some(
        (e) =>
          e.type === 'code_inserted_from_assistant' &&
          (JSON.parse(e.payload_json) as { assistantMessageId?: number }).assistantMessageId ===
            assistantMsg.id,
      ),
    ).toBe(true);
    // unknown / foreign message ids are rejected
    expect(() => recordAssistantCodeInsert(idD, 999_999)).toThrow(AssistantError);
    expect(() => recordAssistantCodeInsert(idA, assistantMsg.id)).toThrow(AssistantError);
  });

  it('report carries assistant usage stats and the AI-assisted sections', async () => {
    const row = getAssessmentRow(idA)!;
    const qRow = getQuestionRow(row.question_id!)!;
    // the candidate writes the solution (clean problem — the reference is the oracle)
    saveCode(idA, qRow.reference_code);

    const sub = await submitAssessment(idA);
    expect(sub.hiddenPassed).toBe(6);

    const md = buildReportMarkdown(idA);
    expect(md).toContain('**AI assistant:** enabled');
    expect(md).toContain('2 turn(s) used, 1 blocked by answer protection');
    // AI-assisted report structure
    expect(md).toContain('# AI-Assisted Coding Assessment Report');
    expect(md).toContain('## 5. Complete AI Conversation');
    expect(md).toContain('## 6. Token Usage');
    expect(md).toContain('## 11. AI Collaboration Analysis Data');
    expect(md).toContain('**Assistance mode:** reference');
    // the conversation section carries the recorded turns with usage
    expect(md).toContain('### Candidate —');
    expect(md).toContain('(ESTIMATED)');
  });

  afterAll(() => {
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});