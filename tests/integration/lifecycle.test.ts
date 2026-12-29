import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dap-lifecycle-'));
process.env.DAP_DATA_DIR = tmpDir;
// The stub fixture questions share titles across assessment types (and across
// tests in this file); dedup would reject the repeats as duplicates.
process.env.DAP_DISABLE_DEDUPE = '1';

const { initDb, closeDb, getDb } = await import('../../server/db.js');
const { seedSettingsFromEnv } = await import('../../server/settings.js');
const sandboxMod = await import('../../server/sandbox/index.js');
const {
  createAssessment,
  startAssessment,
  saveCode,
  runVisibleTestsAsync,
  submitAssessment,
  getAssessmentView,
  getAssessmentRow,
  getQuestionRow,
  getTests,
  getSnapshots,
  timeoutSweep,
  requestHint,
} = await import('../../server/assessments.js');
const { getEvents } = await import('../../server/events.js');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

initDb();
seedSettingsFromEnv(); // LLM_PROVIDER unset -> stub provider

const status = await sandboxMod.probeBackends();
const hasSandbox = !!status.active;

describe.skipIf(!hasSandbox)('full assessment lifecycle (stub LLM + real sandbox)', () => {
  let assessmentId: string;
  let questionId: string;

  it('generates and sandbox-validates a question (READY)', async () => {
    assessmentId = createAssessment({
      difficulty: 'Easy',
      visibleCount: 2,
      hiddenCount: 6,
      durationMin: 20,
    });
    const deadline = Date.now() + 90_000;
    let row = getAssessmentRow(assessmentId);
    while (Date.now() < deadline && row?.status !== 'READY') {
      if (row?.status === 'IDLE' && row.last_error) {
        throw new Error(`generation failed: ${row.last_error}`);
      }
      await sleep(500);
      row = getAssessmentRow(assessmentId);
    }
    expect(row?.status).toBe('READY');
    questionId = row!.question_id!;

    const view = getAssessmentView(assessmentId);
    expect(view.question?.title).toBe('Counting the Positive Numbers');
    expect(view.question?.visibleCount).toBe(2);
    expect(view.question?.hiddenCount).toBe(6);
  });

  it('records completed three-stage generation progress', () => {
    const gp = getAssessmentView(assessmentId).generationProgress;
    expect(gp).not.toBeNull();
    expect(gp!.phase).toBe('done');
    expect(gp!.ideation).toBe('done');
    expect(gp!.generating).toBe('done');
    expect(gp!.validating).toBe('done');
  });

  it('never exposes hidden test data or reference material in the client view', () => {
    const hidden = getTests(questionId, ['hidden']);
    expect(hidden.length).toBe(6);
    const viewJson = JSON.stringify(getAssessmentView(assessmentId));
    for (const t of hidden) {
      // distinctive long-input substrings must not appear anywhere in the view
      const probe = t.input.replace(/\n/g, '\\n').slice(0, 40);
      if (probe.length > 8) {
        expect(viewJson.includes(probe), `hidden input leaked: ${probe}`).toBe(false);
      }
    }
    expect(viewJson.includes('reference_solution')).toBe(false);
    expect(viewJson.includes('intended_approach')).toBe(false);
    expect(viewJson.includes('bug_explanations')).toBe(false);
    expect(viewJson.includes('reference_code')).toBe(false);
    const q = getQuestionRow(questionId)!;
    expect(q.reference_code).toContain('int main'); // reference exists server-side
  });

  it('starts the assessment with an empty editor (clean problem, no starter)', async () => {
    startAssessment(assessmentId);
    const view = getAssessmentView(assessmentId);
    expect(view.status).toBe('IN_PROGRESS');
    // clean problem: there is no starter code — the candidate writes the solution
    expect(view.workingCode).toBe('');
    expect(getQuestionRow(questionId)!.starter_code).toBe('');
  });

  it('records a failing visible run when the written code is wrong', async () => {
    // a compiling-but-wrong attempt written by the candidate (not a planted bug)
    saveCode(
      assessmentId,
      `#include <iostream>\nusing namespace std;\n\nint main() {\n    int n;\n    if (!(cin >> n)) return 0;\n    int count = 0;\n    for (int i = 0; i < n; i++) {\n        int x;\n        cin >> x;\n        if (x >= 0) {\n            count++;\n        }\n    }\n    cout << count << endl;\n    return 0;\n}\n`,
    );
    const run = await runVisibleTestsAsync(assessmentId);
    expect(run.compileOk).toBe(true);
    expect(run.results.length).toBe(2);
    const failed = run.results.filter((r) => !r.passed);
    expect(failed.length).toBeGreaterThanOrEqual(1);
    expect(getEvents(assessmentId).map((e) => e.type)).toContain('tests_failed');
  });

  it('records compile failures as events when code does not compile', async () => {
    saveCode(assessmentId, 'this is not cpp');
    const run = await runVisibleTestsAsync(assessmentId);
    expect(run.compileOk).toBe(false);
    expect(run.compileOutput.length).toBeGreaterThan(0);
    const events = getEvents(assessmentId).map((e) => e.type);
    expect(events).toContain('compile_failed');
  });

  it('writes the solution, passes visible tests, submits, and evaluates hidden tests', async () => {
    // the candidate writes the correct solution (the reference IS the oracle)
    const solution = getQuestionRow(questionId)!.reference_code;
    saveCode(assessmentId, solution);

    const run = await runVisibleTestsAsync(assessmentId);
    expect(run.compileOk).toBe(true);
    expect(run.results.every((r) => r.passed)).toBe(true);

    const sub = await submitAssessment(assessmentId);
    expect(sub.hiddenPassed).toBe(6);
    expect(sub.hiddenTotal).toBe(6);
    expect(sub.status).toBe('REPORT_GENERATED');
    const correctness = sub.score.components.find((c) => c.name === 'Functional correctness');
    expect(correctness?.points).toBe(40);
    expect(sub.score.total).toBeGreaterThanOrEqual(90);

    const view = getAssessmentView(assessmentId);
    expect(view.status).toBe('REPORT_GENERATED');
    expect(view.hiddenSummary?.passed).toBe(6);
    expect(view.finalCode).toBe(solution);
    expect(view.reportReady).toBe(true);
  });

  it('produces a complete 14-section report with the evaluator system prompt', async () => {
    const { getReport } = await import('../../server/assessments.js');
    const report = getReport(assessmentId)!;
    expect(report).not.toBeNull();
    expect(report.filename).toMatch(/^ai_assisted_coding_assessment_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}\.md$/);
    const md = report.markdown;
    const sections = [
      '## 1. Evaluation Instructions for ChatGPT',
      'SYSTEM PROMPT — BEGIN',
      '## 2. Assessment Metadata',
      '## 3. Original Problem Statement',
      "## 4. Candidate's Initial Approach",
      '## 5. Complete AI Conversation',
      '## 6. Token Usage',
      '## 7. Code Evolution',
      '## 8. Test Execution History',
      '## 9. Final Submitted Code',
      '## 10. Objective Evaluation',
      '## 11. AI Collaboration Analysis Data',
      '## 12. Reference Solution and Explanation',
      '## 13. Questions for the ChatGPT Evaluator',
      '## 14. Personalised Improvement Plan',
    ];
    for (const s of sections) {
      expect(md.includes(s), `report missing: ${s}`).toBe(true);
    }
    // hidden inputs withheld without educational reveal
    expect(md.includes('educational reveal was disabled')).toBe(true);
    // reference material is present but clearly labeled
    expect(md.includes('ASSESSMENT-AUTHORITATIVE REFERENCE MATERIAL')).toBe(true);
    // work history includes diffs between snapshots
    expect(md.includes('```diff')).toBe(true);
    // AI assistance was disabled for this fixture -> the conversation section says so
    expect(md.includes('AI assistance was disabled for this assessment — no conversation exists.')).toBe(true);
  });

  it('records snapshots and the full event log', () => {
    const snaps = getSnapshots(assessmentId);
    const triggers = snaps.map((s) => s.trigger);
    expect(triggers).toContain('start');
    expect(triggers).toContain('test_run');
    expect(triggers).toContain('submit');
    const types = getEvents(assessmentId).map((e) => e.type);
    for (const t of [
      'assessment_started',
      'question_generated',
      'starter_loaded',
      'tests_run',
      'tests_failed',
      'tests_passed',
      'compile_failed',
      'submission_attempted',
      'submitted',
      'hidden_evaluation_completed',
      'report_generated',
    ]) {
      expect(types, `missing event ${t}`).toContain(t);
    }
  });

  it('rejects code edits after the report is generated', () => {
    expect(() => saveCode(assessmentId, '// hacked')).toThrow(/in progress/i);
  });

  it('auto-submits the last saved code when the deadline passes', async () => {
    const id2 = createAssessment({ difficulty: 'Medium', durationMin: 20 });
    const deadline = Date.now() + 90_000;
    let row = getAssessmentRow(id2);
    while (Date.now() < deadline && row?.status !== 'READY') {
      await sleep(500);
      row = getAssessmentRow(id2);
    }
    expect(row?.status).toBe('READY');
    startAssessment(id2);
    // edit once so the auto-submit has something to freeze
    saveCode(id2, getQuestionRow(row!.question_id!)!.starter_code + '\n// touched\n');
    // force the deadline into the past
    getDb()
      .prepare('UPDATE assessments SET deadline_at = ? WHERE id = ?')
      .run(Date.now() - 1000, id2);
    await timeoutSweep();
    const v2 = getAssessmentView(id2);
    expect(['EVALUATED', 'REPORT_GENERATED']).toContain(v2.status);
    expect(v2.finalCode).toContain('// touched');
    const types = getEvents(id2).map((e) => e.type);
    expect(types).toContain('timeout_auto_submit');
    expect(types).toContain('hidden_evaluation_completed');
  });

  it('enforces the hint policy (disabled by default, progressive when enabled)', async () => {
    const id3 = createAssessment({ difficulty: 'Hard', hintsEnabled: true, durationMin: 20 });
    const deadline = Date.now() + 90_000;
    let row = getAssessmentRow(id3);
    while (Date.now() < deadline && row?.status !== 'READY') {
      await sleep(500);
      row = getAssessmentRow(id3);
    }
    expect(row?.status).toBe('READY');
    startAssessment(id3);

    const h1 = requestHint(id3);
    expect(h1.index).toBe(1);
    const h2 = requestHint(id3);
    expect(h2.index).toBe(2);
    const h3 = requestHint(id3);
    expect(h3.index).toBe(3);
    expect(() => requestHint(id3)).toThrow(/All hints/);

    const view = getAssessmentView(id3);
    expect(view.hints.revealed).toHaveLength(3);
    // hints must never reveal the reference solution
    const ref = getQuestionRow(row!.question_id!)!.reference_code;
    for (const h of view.hints.revealed) {
      expect(ref.includes(h.text)).toBe(false);
    }
  });

  it('debugging hints are tiered and spoiler-free; hint 3 waits for a failing run', async () => {
    const id = createAssessment({
      difficulty: 'Easy',
      type: 'debugging',
      hintsEnabled: true,
      visibleCount: 2,
      hiddenCount: 5,
      durationMin: 20,
    });
    const deadline = Date.now() + 90_000;
    let row = getAssessmentRow(id);
    while (Date.now() < deadline && row?.status !== 'READY') {
      if (row?.status === 'IDLE' && row.last_error) {
        throw new Error(`generation failed: ${row.last_error}`);
      }
      await sleep(500);
      row = getAssessmentRow(id);
    }
    expect(row?.status).toBe('READY');
    startAssessment(id);

    const h1 = requestHint(id);
    const h2 = requestHint(id);
    // Hint 3 is gated: no failing visible run yet.
    expect(() => requestHint(id)).toThrow(/unlocks after a visible test run that fails/);

    // The buggy starter fails the first visible test — that failure unlocks hint 3.
    const run = await runVisibleTestsAsync(id);
    expect(run.compileOk).toBe(true);
    expect(run.results.some((r) => !r.passed)).toBe(true);
    const h3 = requestHint(id);
    expect(() => requestHint(id)).toThrow(/All hints/);

    // Tier roles: phase name, invariant question, edge-case categories.
    expect(h1.text).toMatch(/phase/);
    expect(h2.text).toMatch(/off-by-one/i);
    expect(h3.text).toMatch(/categories/i);

    // No hint may quote the starter, state the fix, or plug in instance values.
    const q = getQuestionRow(row!.question_id!)!;
    const explanations = JSON.parse(q.bug_explanations_json) as { description: string; fix: string }[];
    const starterLines = q.starter_code.split('\n').map((l) => l.trim()).filter(Boolean);
    for (const h of [h1, h2, h3]) {
      expect(q.reference_code.includes(h.text)).toBe(false);
      for (const e of explanations) {
        expect(h.text).not.toContain(e.description);
        expect(h.text).not.toContain(e.fix);
      }
      for (const line of starterLines) {
        if (line.length >= 8) expect(h.text).not.toContain(line);
      }
      expect(h.text).not.toMatch(/\bfor\b\s*\(/);
      expect(h.text).not.toContain('>=');
      expect(h.text).not.toContain('size() - 1');
      expect(h.text).not.toContain('2 2 2 2 2 2');
      expect(h.text).not.toContain('adj[');
    }

    const view = getAssessmentView(id);
    expect(view.hints.revealed).toHaveLength(3);
  });
});

afterAll(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});