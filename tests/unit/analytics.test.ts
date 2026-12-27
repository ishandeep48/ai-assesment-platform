import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Isolated temp DB, created before db.js is loaded (DATA_DIR is read at import).
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dap-analytics-'));
process.env.DAP_DATA_DIR = tmpDir;

const { initDb, closeDb, getDb } = await import('../../server/db.js');
const { getAnalytics } = await import('../../server/analytics.js');
import type { AnalyticsView } from '../../shared/types.js';

const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();

function seedQuestion(id: string, assessmentId: string, difficulty: string, topic: string) {
  getDb()
    .prepare(
      `INSERT INTO questions (id, assessment_id, title, statement, input_format, output_format,
        constraints, expected_behaviour, intended_approach, starter_code, reference_code,
        bug_explanations_json, difficulty, topic, time_complexity, space_complexity, content_hash)
       VALUES (?,?, 'T', 's', 'in', 'out', 'c', 'eb', 'ia', 'sc', 'rc', '[]', ?, ?, 'tc', 'spc', 'h')`,
    )
    .run(id, assessmentId, difficulty, topic);
}

function seedHiddenTest(questionId: string, category: string): number {
  const r = getDb()
    .prepare(
      `INSERT INTO tests (question_id, kind, category, input, expected_output, ord)
       VALUES (?, 'hidden', ?, 'in', 'out', 1)`,
    )
    .run(questionId, category);
  return Number(r.lastInsertRowid);
}

let a: AnalyticsView;

beforeAll(() => {
  initDb();
  const db = getDb();

  // Two completed assessments (one today, one yesterday) + one in progress.
  db.prepare(
    `INSERT INTO assessments (id, status, config_json, created_at, submitted_at, time_used_s, score, score_json, question_id)
     VALUES ('a1', 'EVALUATED', '{}', ?, ?, 600, 80, ?, 'q1')`,
  ).run(
    now - 3 * DAY,
    now,
    JSON.stringify({
      total: 80,
      band: 'good',
      components: [
        { name: 'Functional correctness', points: 30, max: 40, detail: '' },
        { name: 'Visible tests', points: 10, max: 10, detail: '' },
      ],
    }),
  );
  db.prepare(
    `INSERT INTO assessments (id, status, config_json, created_at, submitted_at, time_used_s, score, score_json, question_id)
     VALUES ('a2', 'EVALUATED', '{}', ?, ?, 900, 60, ?, 'q2')`,
  ).run(
    now - 4 * DAY,
    now - DAY,
    JSON.stringify({
      total: 60,
      band: 'ok',
      components: [
        { name: 'Functional correctness', points: 20, max: 40, detail: '' },
        { name: 'Visible tests', points: 5, max: 10, detail: '' },
      ],
    }),
  );
  db.prepare(
    `INSERT INTO assessments (id, status, config_json, created_at, question_id)
     VALUES ('a3', 'IN_PROGRESS', '{}', ?, NULL)`,
  ).run(now - DAY);

  seedQuestion('q1', 'a1', 'Easy', 'Arrays');
  seedQuestion('q2', 'a2', 'Medium', 'Strings');

  // Hidden tests + runs: empty missed twice, boundary missed once.
  const t1 = seedHiddenTest('q1', 'boundary');
  const t2 = seedHiddenTest('q1', 'empty');
  const t3 = seedHiddenTest('q1', 'empty');
  const t4 = seedHiddenTest('q2', 'boundary');
  db.prepare(
    `INSERT INTO test_runs (assessment_id, ts, kind, compile_ok, results_json, duration_ms)
     VALUES ('a1', ?, 'hidden', 1, ?, 100)`,
  ).run(now, JSON.stringify([
    { testId: t1, passed: true },
    { testId: t2, passed: false },
    { testId: t3, passed: false },
  ]));
  db.prepare(
    `INSERT INTO test_runs (assessment_id, ts, kind, compile_ok, results_json, duration_ms)
     VALUES ('a2', ?, 'hidden', 1, ?, 100)`,
  ).run(now - DAY, JSON.stringify([{ testId: t4, passed: false }]));

  // Two hint requests, one blocked assistant turn.
  db.prepare(
    `INSERT INTO events (assessment_id, ts, type, payload_json) VALUES ('a1', ?, 'hint_requested', '{}')`,
  ).run(now);
  db.prepare(
    `INSERT INTO events (assessment_id, ts, type, payload_json) VALUES ('a2', ?, 'hint_requested', '{}')`,
  ).run(now - DAY);
  db.prepare(
    `INSERT INTO assistant_messages (assessment_id, ts, role, content, blocked) VALUES ('a1', ?, 'assistant', 'x', 1)`,
  ).run(now);

  a = getAnalytics();
});

afterAll(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('getAnalytics', () => {
  it('summarises totals, averages and streak', () => {
    expect(a.summary.total).toBe(3);
    expect(a.summary.completed).toBe(2);
    expect(a.summary.completionRate).toBeCloseTo(2 / 3, 5);
    expect(a.summary.avgScore).toBe(70);
    expect(a.summary.avgTimeS).toBe(750);
    expect(a.summary.bestScore).toBe(80);
    expect(a.summary.streak).toBe(2); // completions today + yesterday
  });

  it('breaks performance down by difficulty and topic', () => {
    expect(a.byDifficulty).toEqual([
      { key: 'Easy', count: 1, avgScore: 80, avgTimeS: 600 },
      { key: 'Medium', count: 1, avgScore: 60, avgTimeS: 900 },
    ]);
    expect(a.byTopic).toEqual([
      { key: 'Arrays', count: 1, avgScore: 80, avgTimeS: 600 },
      { key: 'Strings', count: 1, avgScore: 60, avgTimeS: 900 },
    ]);
  });

  it('builds a chronological trend of completions', () => {
    expect(a.trend).toHaveLength(2);
    expect(a.trend[0].score).toBe(60); // a2 (yesterday) first
    expect(a.trend[1].score).toBe(80); // a1 (today) last
    expect(a.trend[1].timeUsedS).toBe(600);
  });

  it('averages points per score component', () => {
    expect(a.componentAverages).toEqual([
      { name: 'Functional correctness', avgPoints: 25, max: 40 },
      { name: 'Visible tests', avgPoints: 7.5, max: 10 },
    ]);
  });

  it('counts hints and blocked assistant turns', () => {
    expect(a.hintsUsed).toBe(2);
    expect(a.assistantBlocked).toBe(1);
  });

  it('lists most-missed hidden-test categories first', () => {
    expect(a.missedCategories).toEqual([
      { category: 'empty', missed: 2, total: 2 },
      { category: 'boundary', missed: 1, total: 2 },
    ]);
  });
});