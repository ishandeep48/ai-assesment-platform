import { createTwoFilesPatch } from 'diff';
import { getDb } from './db.js';
import type { AssessmentRow, QuestionRow, TestRow } from './assessments.js';
import { getEvents, getSnapshots } from './events.js';
import { getTests, getRuns, getAssessmentRow, getQuestionRow } from './assessments.js';
import { getAssistantStats } from './assistant.js';
import { getSandboxStatus } from './sandbox/index.js';
import type { AssessmentConfig, ScoreResult, VisibleTestResult } from '../shared/types.js';
import { SCORING_FORMULA_TEXT } from '../shared/scoring.js';

const EVALUATOR_SYSTEM_PROMPT = `You are a strict but constructive technical interviewer and debugging-assessment evaluator.
A candidate has just completed a timed C++ debugging assessment. This report contains everything you need: the original question, the original buggy starter code, the candidate's timestamped work history (code snapshots and diffs), the visible-test execution history, the final submitted code, aggregate hidden-test results, and an objective score breakdown.

Your task:
1. Evaluate the candidate's DEBUGGING PROCESS, not only the final outcome. Inspect the original buggy code and the final submitted code, and analyse the changes and iteration history between snapshots.
2. Distinguish genuine debugging skill from lucky guesses: did edits move systematically toward the root cause, or were they random changes that happened to pass tests?
3. Identify missed edge cases, using the hidden-test failure categories (aggregate only) and the visible-test history.
4. Evaluate the complexity of the final implementation (time and space) against the expected complexity in the report.
5. Evaluate time management using the recorded time used versus the allowed duration.
6. Identify recurring mistakes across the iteration history (e.g. repeated off-by-one edits, thrashing between two wrong fixes).
7. Give a realistic assessment of the candidate's readiness for real-world debugging work and for technical interviews.
8. Do NOT invent events, code changes, or conclusions that are not supported by this report. If something cannot be determined from the report, say so explicitly.
9. Clearly separate objective execution results (compile status, test results, scores, timings recorded by the platform) from your subjective interpretation.
10. Recommend targeted practice based on the demonstrated weaknesses.
11. The objective score in the report is a platform metric, NOT a prediction of any official examination result; treat it as one input among many.
12. The candidate may have used a read-only AI assistant designed as a C++ reference: it can answer syntax, standard-library, algorithm and error-message questions and neutrally explain what code does, but it cannot help the candidate reason toward the bug, reveal the bug, point out where it is, evaluate a proposed fix, or hand over a complete corrected program. The metadata section reports how many assistant turns were used and how many replies were blocked by answer protection. Weigh this when judging independence: using it for syntax or conceptual reference is legitimate, but leaning on it to obtain the answer is worth noting.

Be specific: quote or reference concrete moments from the work history when making each point. Structure your answer as: (a) strengths, (b) debugging mistakes observed, (c) edge-case coverage, (d) complexity analysis, (e) time management, (f) recurring mistakes, (g) readiness verdict with reasoning, (h) targeted practice recommendations.`;

function fmtTs(ts: number | null | undefined): string {
  if (ts == null) return '—';
  const d = new Date(ts);
  return `${d.toLocaleString('sv-SE')} (epoch ${ts})`;
}

function fmtDuration(ms: number | null): string {
  if (ms == null) return 'n/a';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

export function reportFilename(row: AssessmentRow): string {
  const ts = row.evaluated_at ?? row.submitted_at ?? row.created_at;
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `debugging_assessment_${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}.md`;
}

const CATEGORY_EXERCISES: Record<string, string> = {
  boundary:
    'Boundary conditions: practice loop bounds, inclusive/exclusive edges, single-element and minimum-size inputs. Drill off-by-one reasoning by hand-tracing `for` loops on paper.',
  empty:
    'Empty/minimum inputs: practice handling n = 0, empty strings/lines, and missing elements without crashing or special-casing incorrectly.',
  duplicates:
    'Frequency counting: practice hash-map usage (std::unordered_map) for counting, including how duplicate values interact with "first occurrence" and "count" logic.',
  large:
    'Efficiency at scale: practice recognising when an O(n^2) approach will TLE and replacing it with O(n)/O(n log n); always test correctness on large inputs, not just small ones.',
  negative:
    'Negative numbers and signs: practice parity/modulo on negatives, subtraction-induced underflow, and condition logic that assumes non-negative values.',
  normal:
    'Core algorithm tracing: pick the failed problem\'s topic and re-implement it from scratch, then compare against your submitted version to find where your mental model diverged.',
};

export function buildReportMarkdown(assessmentId: string): string {
  const db = getDb();
  const row = getAssessmentRow(assessmentId);
  if (!row) throw new Error('Assessment not found');
  const config = JSON.parse(row.config_json) as AssessmentConfig;
  const q = row.question_id ? getQuestionRow(row.question_id) : undefined;
  if (!q) throw new Error('Question missing for report');

  const visibleTests = getTests(q.id, ['visible']);
  const hiddenTests = getTests(q.id, ['hidden']);
  const events = getEvents(assessmentId);
  const snapshots = getSnapshots(assessmentId);
  const runs = getRuns(assessmentId);
  const score = row.score_json ? (JSON.parse(row.score_json) as ScoreResult) : null;
  const sandbox = getSandboxStatus();
  const reveal = !!row.reveal_hidden_snapshot;

  const categoryById = new Map<number, string>(hiddenTests.map((t) => [t.id, t.category]));
  const testById = new Map<number, TestRow>(
    [...visibleTests, ...hiddenTests].map((t) => [t.id, t]),
  );

  const L: string[] = [];
  const push = (s = '') => L.push(s);

  push('# Debugging Assessment Report');
  push();
  push(`> Generated by the Debugging Assessment Platform on ${fmtTs(Date.now())}.`);
  push('> This report is self-contained: a fresh AI session can evaluate the candidate from this document alone.');
  push();

  // 1. Evaluator instructions
  push('## 1. Evaluation Instructions for ChatGPT');
  push();
  push('Copy the system prompt below into your AI assistant, then provide this entire report:');
  push();
  push('```text');
  push('SYSTEM PROMPT — BEGIN');
  push(EVALUATOR_SYSTEM_PROMPT);
  push('SYSTEM PROMPT — END');
  push('```');
  push();

  // 2. Metadata
  push('## 2. Assessment Metadata');
  push();
  push(`- **Date:** ${fmtTs(row.created_at)}`);
  push(`- **Duration allowed:** ${config.durationMin} minutes`);
  if (row.time_used_s != null) push(`- **Time used:** ${Math.round(row.time_used_s)}s`);
  push(`- **Difficulty:** ${config.difficulty}`);
  push(`- **Language:** C++17`);
  push(`- **Topic:** ${q.topic}${config.topic === 'mixed' ? ' (randomly selected from mixed bank)' : ''}`);
  push(`- **Visible tests:** ${visibleTests.length} | **Hidden tests:** ${hiddenTests.length}`);
  push(`- **Hints enabled:** ${config.hintsEnabled ? 'yes' : 'no'}`);
  const assistantStats = getAssistantStats(row.id);
  push(
    `- **AI assistant:** ${
      config.aiAssistanceEnabled
        ? `enabled — ${assistantStats.turns} turn(s) used, ${assistantStats.blocked} blocked by answer protection`
        : 'disabled'
    }`,
  );
  push(`- **Submission attempts used:** ${row.attempts_used} of ${config.maxAttempts}`);
  push(`- **Execution sandbox:** ${sandbox.active ?? 'none'} (tier: ${sandbox.tier ?? 'n/a'})`);
  if (sandbox.tier === 'weak') {
    push('- **WARNING:** this assessment ran on the explicitly-enabled INSECURE tier — code execution was NOT securely sandboxed.');
  }
  push();
  push('Full configuration:');
  push();
  push('```json');
  push(JSON.stringify(config, null, 2));
  push('```');
  push();

  // 3. Original question
  push('## 3. Original Question');
  push();
  push(`### ${q.title}`);
  push();
  push('**Problem statement**');
  push();
  push(q.statement);
  push();
  push('**Input format**');
  push();
  push(q.input_format);
  push();
  push('**Output format**');
  push();
  push(q.output_format);
  push();
  push('**Constraints**');
  push();
  push(q.constraints);
  push();
  push('**Expected behaviour**');
  push();
  push(q.expected_behaviour);
  push();
  push(`**Expected complexity:** time ${q.time_complexity}, space ${q.space_complexity}`);
  push();
  push('**Visible examples**');
  push();
  for (const [i, t] of visibleTests.entries()) {
    push(`Example ${i + 1}:`);
    push('```text');
    push(`input:    ${JSON.stringify(t.input)}`);
    push(`expected: ${JSON.stringify(t.expected_output)}`);
    push('```');
  }
  push();

  // 4. Original buggy code
  push('## 4. Original Buggy Code (starter)');
  push();
  push('```cpp');
  push(q.starter_code);
  push('```');
  push();

  // 5. Work history
  push('## 5. Candidate\'s Work History');
  push();
  push('### Action log');
  push();
  push('| Time | Action | Details |');
  push('| --- | --- | --- |');
  for (const e of events) {
    const payload = e.payload_json.length > 200 ? `${e.payload_json.slice(0, 200)}…` : e.payload_json;
    push(`| ${fmtTs(e.ts)} | ${e.type} | ${payload.replace(/\|/g, '\\|').replace(/\n/g, ' ')} |`);
  }
  push();
  push(`### Code snapshots (${snapshots.length})`);
  push();
  for (let i = 0; i < snapshots.length; i++) {
    const s = snapshots[i];
    push(`#### Snapshot ${i + 1} — ${s.trigger} at ${fmtTs(s.ts)}`);
    push();
    if (i === 0) {
      push('```cpp');
      push(s.code);
      push('```');
    } else {
      const diff = createTwoFilesPatch(
        `snapshot-${i}`,
        `snapshot-${i + 1}`,
        snapshots[i - 1].code,
        s.code,
        'previous',
        'current',
      );
      push('Diff from previous snapshot:');
      push();
      push('```diff');
      push(diff.trim() || '(no changes)');
      push('```');
    }
    push();
  }
  if (row.final_code) {
    push('### Edit-to-test cadence');
    push();
    const lastEditBefore = (runTs: number): number | null => {
      let last: number | null = null;
      for (const e of events) {
        if (e.type === 'code_modified' || e.type === 'code_reset' || e.type === 'starter_loaded') last = e.ts;
        if (e.ts > runTs) break;
      }
      return last;
    };
    for (const r of runs.filter((x) => x.kind === 'visible')) {
      const last = lastEditBefore(r.ts);
      push(`- Test run at ${fmtTs(r.ts)}${last ? ` — last edit ${Math.max(0, Math.round((r.ts - last) / 1000))}s earlier` : ' — no prior edits recorded'}`);
    }
    push();
  }

  // 6. Test execution history
  push('## 6. Test Execution History');
  push();
  if (runs.length === 0) {
    push('No test runs were recorded.');
  }
  for (const r of runs) {
    const results = JSON.parse(r.results_json) as VisibleTestResult[];
    push(`### ${r.kind === 'visible' ? 'Visible' : 'Hidden'} run at ${fmtTs(r.ts)} (${fmtDuration(r.duration_ms)}, backend: ${r.backend || 'n/a'})`);
    push();
    if (!r.compile_ok) {
      push('**Compilation FAILED:**');
      push();
      push('```text');
      push(r.compile_output || '(no compiler output)');
      push('```');
      push();
      continue;
    }
    push('| Test | Category | Result | Runtime | Memory | Actual output |');
    push('| --- | --- | --- | --- | --- | --- |');
    for (const res of results) {
      const t = testById.get(res.testId);
      const cat = r.kind === 'hidden' ? (categoryById.get(res.testId) ?? '?') : (t?.category ?? 'normal');
      const actual =
        r.kind === 'hidden' && !reveal
          ? '(withheld)'
          : JSON.stringify(res.actual ?? '').slice(0, 160);
      push(
        `| ${res.testId} | ${cat} | ${res.passed ? 'PASS' : 'FAIL'} | ${fmtDuration(res.runtimeMs)} | ${res.memKb != null ? `${res.memKb} KB` : 'n/a'} | ${actual.replace(/\|/g, '\\|').replace(/\n/g, ' ')}${res.error ? ` — ERROR: ${res.error.replace(/\|/g, '\\|')}` : ''} |`,
      );
    }
    push();
    if (r.kind === 'visible') {
      push('Visible test details (input / expected / actual):');
      push();
      for (const res of results) {
        const t = testById.get(res.testId);
        if (!t) continue;
        push(`- Test ${res.testId}: input ${JSON.stringify(t.input)} → expected ${JSON.stringify(t.expected_output)}, actual ${JSON.stringify(res.actual ?? '')} → ${res.passed ? 'PASS' : 'FAIL'}`);
      }
      push();
    }
  }

  // 7. Final submitted code
  push('## 7. Final Submitted Code');
  push();
  push('```cpp');
  push(row.final_code ?? '(no submission recorded)');
  push('```');
  push();

  // 8. Evaluation results
  push('## 8. Evaluation Results');
  push();
  const hiddenRun = runs.filter((r) => r.kind === 'hidden').at(-1);
  if (hiddenRun) {
    const results = JSON.parse(hiddenRun.results_json) as VisibleTestResult[];
    const passed = results.filter((x) => x.passed).length;
    push(`- **Hidden tests passed:** ${passed} / ${results.length}`);
    push(`- **Hidden tests failed:** ${results.length - passed}`);
    const failCats = new Map<string, number>();
    for (const res of results) {
      if (!res.passed) {
        const c = categoryById.get(res.testId) ?? 'normal';
        failCats.set(c, (failCats.get(c) ?? 0) + 1);
      }
    }
    push(
      `- **Failure categories:** ${failCats.size > 0 ? [...failCats.entries()].map(([c, n]) => `${c} (${n})`).join(', ') : 'none'}`,
    );
    const rt = results.map((x) => x.runtimeMs).filter((x): x is number => x != null);
    if (rt.length > 0) {
      push(
        `- **Runtime:** median ${fmtDuration(rt.sort((a, b) => a - b)[Math.floor(rt.length / 2)])}, max ${fmtDuration(Math.max(...rt))}`,
      );
    }
    const mem = results.map((x) => x.memKb).filter((x): x is number => x != null);
    if (mem.length > 0) push(`- **Peak memory:** max ${Math.max(...mem)} KB`);
  } else {
    push('No hidden evaluation recorded.');
  }
  push();
  if (reveal) {
    push('### Appendix: hidden test data (educational reveal enabled)');
    push();
    push('| Test | Category | Input | Expected | Actual | Passed |');
    push('| --- | --- | --- | --- | --- | --- |');
    if (hiddenRun) {
      const results = JSON.parse(hiddenRun.results_json) as VisibleTestResult[];
      for (const res of results) {
        const t = testById.get(res.testId);
        push(
          `| ${res.testId} | ${categoryById.get(res.testId) ?? '?'} | ${JSON.stringify(t?.input ?? '').slice(0, 300)} | ${JSON.stringify(t?.expected_output ?? '').slice(0, 200)} | ${JSON.stringify(res.actual ?? '').slice(0, 200)} | ${res.passed ? 'yes' : 'no'} |`,
        );
      }
    }
    push();
  } else {
    push('_Hidden test inputs and expected outputs are withheld from this report (educational reveal was disabled). Aggregate results and failure categories are shown above._');
    push();
  }

  // 9. Reference solution + bug analysis
  push('## 9. Reference Solution and Bug Analysis');
  push();
  push('> **ASSESSMENT-AUTHORITATIVE REFERENCE MATERIAL.** This section was intentionally excluded from the candidate\'s view during the assessment. It is included here for post-assessment review only.');
  push();
  push('**Intended approach**');
  push();
  push(q.intended_approach);
  push();
  push('**Correct reference implementation**');
  push();
  push('```cpp');
  push(q.reference_code);
  push('```');
  push();
  push('**Bug analysis (explanations of the planted bugs)**');
  push();
  const explanations = JSON.parse(q.bug_explanations_json) as { description: string; fix: string }[];
  for (const [i, e] of explanations.entries()) {
    push(`${i + 1}. ${e.description}`);
    push(`   - Fix: ${e.fix}`);
  }
  push();

  // 10. Performance analysis
  push('## 10. Performance Analysis');
  push();
  if (score) {
    push(`**Objective score: ${score.total} / 100 (${score.band})**`);
    push();
    push('| Component | Points | Max | Basis |');
    push('| --- | --- | --- | --- |');
    for (const c of score.components) {
      push(`| ${c.name} | ${c.points} | ${c.max} | ${c.detail} |`);
    }
    push();
    push('**Scoring methodology (verbatim):**');
    push();
    push('```text');
    push(SCORING_FORMULA_TEXT);
    push('```');
    push();
    push('_This objective score measures platform-observed outcomes. It is not a prediction of any official examination result. Subjective code quality is deliberately excluded here and is evaluated by the ChatGPT evaluator using sections 4–7._');
  } else {
    push('No score recorded.');
  }
  push();

  // 11. Questions for evaluator
  push('## 11. Questions for the ChatGPT Evaluator');
  push();
  push('Please analyse:');
  push();
  push('1. What did the candidate do well during this debugging session?');
  push('2. What debugging mistakes did they make, and at which points in the iteration history?');
  push('3. Did they understand the underlying bug(s), or did they arrive at a passing state by trial and error?');
  push('4. Did they test edge cases proactively (before/without being told about hidden tests)?');
  push('5. Did they overcomplicate the solution, and could the fix have been more minimal?');
  push('6. What should they practise next, based specifically on the evidence in this report?');
  push();

  // 12. Recommended next exercises
  push('## 12. Recommended Next Exercises');
  push();
  const recs = new Set<string>();
  if (hiddenRun) {
    const results = JSON.parse(hiddenRun.results_json) as VisibleTestResult[];
    const failedCats = new Set<string>();
    for (const res of results) {
      if (!res.passed) failedCats.add(categoryById.get(res.testId) ?? 'normal');
    }
    for (const c of failedCats) {
      if (CATEGORY_EXERCISES[c]) recs.add(CATEGORY_EXERCISES[c]);
    }
  }
  const compileFailures = runs.filter((r) => !r.compile_ok).length;
  if (compileFailures >= 3) {
    recs.add('Compiler-error literacy: with ' + compileFailures + ' compile failures recorded, practise reading g++ diagnostics precisely (first error, caret position, template noise) before editing.');
  }
  const visibleRunCount = runs.filter((r) => r.kind === 'visible').length;
  if (visibleRunCount < 2) {
    recs.add('Testing cadence: only ' + visibleRunCount + ' visible test run(s) were made. Practise an earlier, more frequent verify-after-every-change loop.');
  }
  const hintsUsed = events.filter((e) => e.type === 'hint_requested').length;
  if (hintsUsed > 0) {
    recs.add(`Independent debugging: ${hintsUsed} hint(s) were used. Next time, attempt structured hand-tracing of one failing example before reaching for hints.`);
  }
  if (row.time_used_s != null && config.durationMin > 0 && row.time_used_s > 0.8 * config.durationMin * 60) {
    recs.add('Timeboxing: the candidate used most of the allotted time. Practise a fixed loop — reproduce → hypothesise → minimal fix → verify — with a hard cutoff for each hypothesis.');
  }
  if (recs.size === 0) {
    recs.add('No specific weaknesses detected from the recorded data. Continue with randomized mixed-topic debugging drills at the next difficulty level.');
  }
  let n = 1;
  for (const r of recs) {
    push(`${n}. ${r}`);
    n++;
  }
  push();
  push('---');
  push('_End of report. All data above was recorded by the Debugging Assessment Platform from this session._');

  void db;
  return L.join('\n');
}