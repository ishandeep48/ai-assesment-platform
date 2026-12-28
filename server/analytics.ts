import { queryAll, queryOne } from './db.js';
import type {
  AnalyticsView,
  AnalyticsGroup,
  AnalyticsTrendPoint,
  AnalyticsComponentAvg,
  AnalyticsMissedCategory,
  TestCategory,
  VisibleTestResult,
  ScoreResult,
} from '../shared/types.js';

/**
 * Read-only performance analytics, aggregated server-side from the existing
 * tables (assessments ⨝ questions, events, assistant_messages, test_runs).
 * The dataset is small and local-first, so aggregates are computed in JS after
 * a single join query rather than in many SQL statements.
 */

const COMPLETED_STATUSES = ['EVALUATED', 'REPORT_GENERATED'];

interface AnalyticsRow {
  status: string;
  created_at: number;
  submitted_at: number | null;
  time_used_s: number | null;
  score: number | null;
  score_json: string | null;
  difficulty: string | null;
  topic: string | null;
}

function mean(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((s, v) => s + v, 0) / values.length;
}

const r1 = (n: number) => Math.round(n * 10) / 10;

function count(sql: string, ...params: (string | number | bigint | null)[]): number {
  const row = queryAll<{ c: number | bigint }>(sql, ...params)[0];
  return row ? Number(row.c) : 0;
}

export function getAnalytics(userId?: string): AnalyticsView {
  // When scoping to one user, derived tables (events / assistant_messages /
  // test_runs) are restricted to that user's assessments; `tests` reaches them
  // through questions. Omitted userId = unscoped (legacy / admin-wide view).
  const scope = userId
    ? 'AND assessment_id IN (SELECT id FROM assessments WHERE user_id = ?)'
    : '';
  const scopeParams: (string | number)[] = userId ? [userId] : [];

  const rows = queryAll<AnalyticsRow>(
    `SELECT a.status, a.created_at, a.submitted_at, a.time_used_s, a.score, a.score_json,
            q.difficulty, q.topic
     FROM assessments a LEFT JOIN questions q ON q.id = a.question_id
     ${userId ? 'WHERE a.user_id = ?' : ''}`,
    ...(userId ? [userId] : []),
  );

  const completedRows = rows.filter((r) => COMPLETED_STATUSES.includes(r.status));
  const total = rows.length;
  const completed = completedRows.length;

  const scores = completedRows.map((r) => r.score).filter((s): s is number => s != null);
  const times = completedRows.map((r) => r.time_used_s).filter((t): t is number => t != null);
  const avgScore = mean(scores);
  const avgTimeS = mean(times);
  const bestScore = scores.length ? Math.max(...scores) : null;

  // Day streak: consecutive days (ending today or yesterday) with a completion —
  // same definition as the Dashboard chip.
  const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const doneDays = new Set(
    completedRows.map((r) => dayKey(new Date(r.submitted_at ?? r.created_at))),
  );
  let streak = 0;
  if (doneDays.size > 0) {
    const cur = new Date();
    if (!doneDays.has(dayKey(cur))) cur.setDate(cur.getDate() - 1);
    while (doneDays.has(dayKey(cur))) {
      streak++;
      cur.setDate(cur.getDate() - 1);
    }
  }

  // By difficulty / topic over completed assessments.
  const groupBy = (key: (r: AnalyticsRow) => string | null): AnalyticsGroup[] => {
    const m = new Map<string, { scores: number[]; times: number[] }>();
    for (const r of completedRows) {
      const k = key(r);
      if (!k) continue;
      const g = m.get(k) ?? { scores: [], times: [] };
      if (r.score != null) g.scores.push(r.score);
      if (r.time_used_s != null) g.times.push(r.time_used_s);
      m.set(k, g);
    }
    return [...m.entries()].map(([k, g]) => {
      const aS = mean(g.scores);
      const aT = mean(g.times);
      return {
        key: k,
        count: g.scores.length,
        avgScore: aS != null ? r1(aS) : null,
        avgTimeS: aT != null ? r1(aT) : null,
      };
    });
  };
  const byDifficulty = groupBy((r) => r.difficulty);
  const byTopic = groupBy((r) => r.topic).sort((a, b) => b.count - a.count);

  // Score / time trend across completed assessments, chronological.
  const trend: AnalyticsTrendPoint[] = completedRows
    .slice()
    .sort((a, b) => (a.submitted_at ?? a.created_at) - (b.submitted_at ?? b.created_at))
    .map((r) => {
      const d = new Date(r.submitted_at ?? r.created_at);
      return {
        date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
          d.getDate(),
        ).padStart(2, '0')}`,
        score: r.score,
        timeUsedS: r.time_used_s,
      };
    });

  // Average points per scoring component, parsed from stored score_json.
  const compMap = new Map<string, { sum: number; max: number; n: number }>();
  for (const r of completedRows) {
    if (!r.score_json) continue;
    let parsed: ScoreResult;
    try {
      parsed = JSON.parse(r.score_json) as ScoreResult;
    } catch {
      continue;
    }
    for (const c of parsed.components ?? []) {
      const e = compMap.get(c.name) ?? { sum: 0, max: c.max, n: 0 };
      e.sum += c.points;
      e.max = c.max;
      e.n++;
      compMap.set(c.name, e);
    }
  }
  const componentAverages: AnalyticsComponentAvg[] = [...compMap.entries()].map(([name, e]) => ({
    name,
    avgPoints: r1(e.sum / e.n),
    max: e.max,
  }));

  const hintsUsed = count(
    `SELECT COUNT(*) AS c FROM events WHERE type = 'hint_requested' ${scope}`,
    ...scopeParams,
  );
  const assistantBlocked = count(
    `SELECT COUNT(*) AS c FROM assistant_messages WHERE blocked = 1 ${scope}`,
    ...scopeParams,
  );
  const assistantTurns = count(
    `SELECT COUNT(*) AS c FROM assistant_messages WHERE role = 'assistant' ${scope}`,
    ...scopeParams,
  );
  const aiTokensRow = queryOne<{ s: number | bigint | null }>(
    `SELECT SUM(COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0)) AS s
     FROM assistant_messages WHERE role = 'assistant' ${scope}`,
    ...scopeParams,
  );
  const aiTokensUsed = Number(aiTokensRow?.s ?? 0);

  // Most-missed hidden-test categories: aggregate hidden runs' failed results.
  const testCat = new Map<number, TestCategory>();
  const testCatSql = userId
    ? `SELECT t.id, t.category FROM tests t
       WHERE t.question_id IN (SELECT id FROM questions WHERE assessment_id IN (SELECT id FROM assessments WHERE user_id = ?))`
    : 'SELECT id, category FROM tests';
  for (const t of queryAll<{ id: number; category: TestCategory }>(testCatSql, ...scopeParams)) {
    testCat.set(t.id, t.category);
  }
  const missMap = new Map<TestCategory, { missed: number; total: number }>();
  for (const run of queryAll<{ results_json: string }>(
    `SELECT results_json FROM test_runs WHERE kind = 'hidden' ${scope}`,
    ...scopeParams,
  )) {
    let results: VisibleTestResult[];
    try {
      results = JSON.parse(run.results_json) as VisibleTestResult[];
    } catch {
      continue;
    }
    for (const res of results) {
      const cat = testCat.get(res.testId);
      if (!cat) continue;
      const e = missMap.get(cat) ?? { missed: 0, total: 0 };
      e.total++;
      if (!res.passed) e.missed++;
      missMap.set(cat, e);
    }
  }
  const missedCategories: AnalyticsMissedCategory[] = [...missMap.entries()]
    .map(([category, v]) => ({ category, missed: v.missed, total: v.total }))
    .sort((a, b) => b.missed - a.missed);

  return {
    summary: {
      total,
      completed,
      completionRate: total ? completed / total : 0,
      avgScore: avgScore != null ? r1(avgScore) : null,
      avgTimeS: avgTimeS != null ? r1(avgTimeS) : null,
      bestScore,
      streak,
    },
    byDifficulty,
    byTopic,
    trend,
    componentAverages,
    hintsUsed,
    assistantBlocked,
    assistantTurns,
    aiTokensUsed,
    missedCategories,
  };
}