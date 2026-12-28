import { createTwoFilesPatch } from 'diff';
import type { AssessmentRow, QuestionRow, TestRow } from './assessments.js';
import { getEvents, getSnapshots } from './events.js';
import {
  getTests,
  getRuns,
  getAssessmentRow,
  getQuestionRow,
  getAiBudgetView,
} from './assessments.js';
import { getAssistantStats, getAssistantTranscript } from './assistant.js';
import { getSandboxStatus } from './sandbox/index.js';
import type { AssessmentConfig, AssessmentType, ScoreResult, VisibleTestResult } from '../shared/types.js';
import { SCORING_FORMULA_TEXT } from '../shared/scoring.js';

const EVALUATOR_SYSTEM_PROMPT = `You are a strict but constructive technical interviewer and AI-assisted coding assessment evaluator.
A candidate has just completed a timed C++17 programming assessment in which they could collaborate with an AI coding assistant under time, token and request-count constraints. The assessment is one of two kinds — 'debugging' (the candidate was given a compilable starter program containing a planted logical bug and had to find and fix it) or 'coding' (the candidate was given a clean statement and an empty editor and had to write the solution from scratch); the metadata reports which kind this was, and you should judge the work accordingly. This report contains everything you need: the original problem, the candidate's initial approach, the complete AI conversation with per-message token usage, the candidate's timestamped work history (code snapshots and diffs), copy-to-editor insertions, the visible-test execution history, the final submitted code, aggregate hidden-test results, and an objective score breakdown.

Your task:
1. Evaluate the candidate's WHOLE process, not only the final outcome: problem understanding, instruction quality, how they guided the AI, how they validated what came back, and the iteration history between snapshots.
2. Analyse the AI collaboration concretely: where the AI was used effectively, where the candidate blindly trusted AI output, whether the candidate recognised and corrected incorrect AI output, and whether the final code shows understanding of the generated solution. Judge understanding from the conversation and the edits — never invent it.
3. Distinguish genuine skill from lucky guesses: did edits move systematically toward a correct solution, or were they random changes that happened to pass tests?
4. Check claims vs actual execution: the assistant cannot run code, and only the platform's recorded test runs are evidence. Note any place the candidate treated an unverified AI claim as verified.
5. Identify missed edge cases, using the hidden-test failure categories (aggregate only) and the visible-test history.
6. Evaluate the complexity of the final implementation (time and space) against the expected complexity in the report.
7. Evaluate token efficiency and time management using the recorded usage, request counts, and time used versus the allowed duration — including whether the limited budget was used effectively.
8. Identify recurring mistakes across the iteration history (e.g. repeated similar errors, thrashing between two wrong fixes).
9. Give a realistic assessment of the candidate's readiness for real-world AI-assisted development work and for technical interviews.
10. Do NOT invent events, code changes, prompts, or conclusions that are not supported by this report. If something cannot be determined from the report, say so explicitly.
11. Clearly separate objective execution results (compile status, test results, scores, timings, token usage recorded by the platform) from your subjective interpretation.
12. The metadata section reports the assistant's assistance mode: 'reference' (the main mode — a read-only C++ reference that helps the candidate understand and build, but never writes their solution or judges their code) or 'collaborative' (experimental — a coding assistant that may generate, debug and review code on request, within the token budget). Judge independence accordingly: in reference mode, using it for syntax, concepts or reference is legitimate, but leaning on it to obtain the solution is worth noting; in collaborative mode, evaluate how the candidate directed, verified and integrated the generated code. Never evaluate the local LLM's intelligence — evaluate the HUMAN candidate.
13. Recommend targeted practice based on the demonstrated weaknesses.
14. The objective score in the report is a platform metric, NOT a prediction of any official examination result; treat it as one input among many.

Be specific: quote or reference concrete moments from the work history and the conversation when making each point. Structure your answer as: (a) strengths, (b) mistakes observed (problem-solving and AI-collaboration), (c) edge-case coverage, (d) complexity analysis, (e) token efficiency and time management, (f) recurring mistakes, (g) readiness verdict with reasoning, (h) targeted practice recommendations.`;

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
  return `ai_assisted_coding_assessment_${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}.md`;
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
  const row = getAssessmentRow(assessmentId);
  if (!row) throw new Error('Assessment not found');
  const config = JSON.parse(row.config_json) as AssessmentConfig;
  const type: AssessmentType = row.type === 'debugging' ? 'debugging' : 'coding';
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
  const transcript = getAssistantTranscript(assessmentId);
  const budget = getAiBudgetView(assessmentId);
  const assistantMessages = transcript.filter((m) => m.role === 'assistant');
  const userMessages = transcript.filter((m) => m.role === 'user');
  const insertEvents = events.filter((e) => e.type === 'code_inserted_from_assistant');

  const categoryById = new Map<number, string>(hiddenTests.map((t) => [t.id, t.category]));
  const testById = new Map<number, TestRow>(
    [...visibleTests, ...hiddenTests].map((t) => [t.id, t]),
  );

  const L: string[] = [];
  const push = (s = '') => L.push(s);

  push('# AI-Assisted Coding Assessment Report');
  push();
  push(`> Generated by the AI-Assisted Coding Assessment Platform on ${fmtTs(Date.now())}.`);
  push(
    '> This report is self-contained: a fresh AI session can evaluate the candidate from this document alone.',
  );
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
  push(
    `- **Assessment type:** ${
      type === 'debugging'
        ? 'Debugging — fix a planted-bug starter'
        : 'Coding — write the solution from scratch'
    }`,
  );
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
  if (config.aiAssistanceEnabled) {
    push(`- **Assistance mode:** ${config.aiAssistanceMode}`);
    push(
      `- **AI token budget:** ${config.aiTokenBudget} total — ${budget.usedTokens} used (${budget.remainingTokens} remaining), ` +
        `${budget.requestsUsed}/${config.aiMaxRequests} requests, cap ${config.aiMaxOutputTokens} output tokens/response`,
    );
    push(
      `- **Token figures:** ${
        budget.estimatedTurns > 0
          ? `${budget.estimatedTurns} of ${assistantMessages.length} recorded turn(s) are ESTIMATES (the endpoint did not report usage) — see section 6`
          : 'all recorded turns report provider-actual usage or none'
      }`,
    );
    push(
      `- **Reasoning config:** ${config.aiReasoningLevel}${
        config.aiReasoningLevel !== 'off' && !budget.reasoningApplied
          ? ' (NOT applied by this endpoint/client — replies ran with thinking off)'
          : ''
      }`,
    );
    push(`- **Budget exhausted:** ${budget.exhausted ?? 'no'}`);
  }
  push(`- **Submission attempts used:** ${row.attempts_used} of ${config.maxAttempts}`);
  push(`- **Execution sandbox:** ${sandbox.active ?? 'none'} (tier: ${sandbox.tier ?? 'n/a'})`);
  if (sandbox.tier === 'weak') {
    push(
      '- **WARNING:** this assessment ran on the explicitly-enabled INSECURE tier — code execution was NOT securely sandboxed.',
    );
  }
  push();
  push('Full configuration:');
  push();
  push('```json');
  push(JSON.stringify({ ...config, type }, null, 2));
  push('```');
  push();

  // 3. Original problem statement
  push('## 3. Original Problem Statement');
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

  // 4. Candidate's initial approach
  push("## 4. Candidate's Initial Approach");
  push();
  const firstPrompt = userMessages[0];
  if (firstPrompt) {
    push(`**First prompt to the AI assistant** (${fmtTs(firstPrompt.ts)}):`);
    push();
    push(firstPrompt.content);
    push();
  } else {
    push(
      config.aiAssistanceEnabled
        ? '_No AI prompts were made before the work moved elsewhere — the first recorded interaction came later (see section 5)._'
        : '_AI assistance was not used in this assessment._',
    );
    push();
  }
  const startSnap = snapshots.find((s) => s.trigger === 'start') ?? snapshots[0];
  if (startSnap) {
    push(
      type === 'debugging'
        ? `**Initial editor state** (snapshot "${startSnap.trigger}" at ${fmtTs(startSnap.ts)}): the editor started with a BUGGY STARTER program — a compilable C++17 program containing a planted logical bug. The candidate's task was to find and fix that bug.`
        : `**Initial editor state** (snapshot "${startSnap.trigger}" at ${fmtTs(startSnap.ts)}): the editor started EMPTY — the candidate wrote the solution from scratch.`,
    );
    push();
    if (startSnap.code.trim()) {
      push('```cpp');
      push(startSnap.code);
      push('```');
      push();
    }
  }
  if (config.aiAssistanceEnabled && userMessages.length > 1) {
    push(
      `_(The candidate sent ${userMessages.length} prompt(s) in total; the rest are in section 5.)_`,
    );
    push();
  }

  // 5. Complete AI conversation
  push('## 5. Complete AI Conversation');
  push();
  if (transcript.length === 0) {
    push(
      config.aiAssistanceEnabled
        ? '_No AI conversation was recorded for this assessment._'
        : '_AI assistance was disabled for this assessment — no conversation exists._',
    );
    push();
  } else {
    push(
      '_Every recorded message, chronologically, with code blocks preserved verbatim. Per-message token usage, model, duration and flags follow each assistant message._',
    );
    push();
    let turn = 0;
    for (const m of transcript) {
      if (m.role === 'user') {
        push(`### Candidate — ${fmtTs(m.ts)}`);
        push();
        push(m.content);
        push();
      } else {
        turn++;
        const usageBits: string[] = [];
        if (m.inputTokens != null || m.outputTokens != null) {
          usageBits.push(
            `↑ ${m.inputTokens ?? '—'} in · ↓ ${m.outputTokens ?? '—'} out${m.tokensEstimated ? ' (ESTIMATED)' : ' (provider-reported)'}`,
          );
        }
        if (m.model) usageBits.push(`model: ${m.model}`);
        if (m.durationMs != null) usageBits.push(`duration: ${fmtDuration(m.durationMs)}`);
        if (m.blocked) usageBits.push('BLOCKED by answer protection');
        if (m.codeGenerated) usageBits.push('contains code block(s)');
        usageBits.push(m.copiedToEditor ? 'code inserted into editor' : 'code not inserted');
        push(`### Assistant (turn ${turn}) — ${fmtTs(m.ts)}`);
        push();
        push(`_${usageBits.join(' · ')}_`);
        push();
        push(m.content);
        push();
      }
    }
  }

  // 6. Token usage
  push('## 6. Token Usage');
  push();
  if (!config.aiAssistanceEnabled) {
    push('_AI assistance was disabled — no token budget applied._');
    push();
  } else {
    const inSum = assistantMessages.reduce((s, m) => s + (m.inputTokens ?? 0), 0);
    const outSum = assistantMessages.reduce((s, m) => s + (m.outputTokens ?? 0), 0);
    push(`- **Total budget:** ${config.aiTokenBudget} tokens (input + output)`);
    push(
      `- **Consumed:** ${budget.usedTokens} tokens (recorded per-message figures sum to ${inSum} in + ${outSum} out) — **remaining: ${budget.remainingTokens}**`,
    );
    push(
      `- **Requests:** ${budget.requestsUsed} of ${config.aiMaxRequests} allowed; per-response output cap: ${config.aiMaxOutputTokens} tokens`,
    );
    push(
      `- **Reasoning:** ${config.aiReasoningLevel}${
        config.aiReasoningLevel !== 'off' && !budget.reasoningApplied
          ? ' — NOT applied by this endpoint/client'
          : ''
      }`,
    );
    push(
      `- **Exhausted:** ${budget.exhausted ? `yes (${budget.exhausted} limit)` : 'no'}${
        budget.exhausted ? ' — further AI requests were blocked; the conversation and editor remained usable.' : ''
      }`,
    );
    if (budget.estimatedTurns > 0) {
      push(
        `- **Honesty note:** ${budget.estimatedTurns} of ${assistantMessages.length} recorded turn(s) use ESTIMATED token figures (the endpoint did not report usage). Estimates are labelled per row below and are never presented as exact.`,
      );
    }
    push();
    if (assistantMessages.length > 0) {
      push('| # | Time | Input | Output | Figures | Model | Duration | Blocked | Code | Inserted |');
      push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
      assistantMessages.forEach((m, i) => {
        push(
          `| ${i + 1} | ${fmtTs(m.ts)} | ${m.inputTokens ?? '—'} | ${m.outputTokens ?? '—'} | ${m.tokensEstimated ? 'estimated' : 'actual'} | ${m.model || '—'} | ${fmtDuration(m.durationMs)} | ${m.blocked ? 'yes' : 'no'} | ${m.codeGenerated ? 'yes' : 'no'} | ${m.copiedToEditor ? 'yes' : 'no'} |`,
        );
      });
      push();
    }
    const budgetEvents = events.filter((e) =>
      ['ai_budget_initialized', 'ai_budget_exhausted', 'ai_request_blocked'].includes(e.type),
    );
    if (budgetEvents.length > 0) {
      push('**Budget event log:**');
      push();
      for (const e of budgetEvents) {
        push(`- ${fmtTs(e.ts)} — \`${e.type}\` ${e.payload_json}`);
      }
      push();
    }
  }

  // 7. Code evolution
  push('## 7. Code Evolution');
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
  if (config.aiAssistanceEnabled) {
    const neverInserted = assistantMessages.filter((m) => m.codeGenerated && !m.copiedToEditor);
    push('### AI-generated code integration');
    push();
    push(`- Assistant replies containing code blocks: ${budget.codeGeneratedTurns}`);
    push(`- Explicit copy-to-editor insertions: ${insertEvents.length}`);
    for (const e of insertEvents) {
      const p = JSON.parse(e.payload_json) as { assistantMessageId?: number };
      push(`  - ${fmtTs(e.ts)} — inserted code from assistant message #${p.assistantMessageId ?? '?'}`);
    }
    push(
      `- Generated-but-never-inserted replies: ${neverInserted.length} (a message whose code block was never explicitly inserted — a detectable rejection/correction signal, not a psychological conclusion)`,
    );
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
      push(
        `- Test run at ${fmtTs(r.ts)}${last ? ` — last edit ${Math.max(0, Math.round((r.ts - last) / 1000))}s earlier` : ' — no prior edits recorded'}`,
      );
    }
    push();
  }

  // 8. Test execution history
  push('## 8. Test Execution History');
  push();
  push(
    '_Compile attempts and every VISIBLE run (input / expected / actual / pass-fail / runtime). Hidden tests were executed once after submission; their aggregate results are in section 10 — hidden inputs and expected outputs are never disclosed here._',
  );
  push();
  const visibleRuns = runs.filter((r) => r.kind === 'visible');
  if (visibleRuns.length === 0) {
    push('No visible test runs were recorded.');
    push();
  }
  for (const r of visibleRuns) {
    const results = JSON.parse(r.results_json) as VisibleTestResult[];
    push(`### Visible run at ${fmtTs(r.ts)} (${fmtDuration(r.duration_ms)}, backend: ${r.backend || 'n/a'})`);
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
      const actual = JSON.stringify(res.actual ?? '').slice(0, 160);
      push(
        `| ${res.testId} | ${t?.category ?? 'normal'} | ${res.passed ? 'PASS' : 'FAIL'} | ${fmtDuration(res.runtimeMs)} | ${res.memKb != null ? `${res.memKb} KB` : 'n/a'} | ${actual.replace(/\|/g, '\\|').replace(/\n/g, ' ')}${res.error ? ` — ERROR: ${res.error.replace(/\|/g, '\\|')}` : ''} |`,
      );
    }
    push();
    push('Visible test details (input / expected / actual):');
    push();
    for (const res of results) {
      const t = testById.get(res.testId);
      if (!t) continue;
      push(
        `- Test ${res.testId}: input ${JSON.stringify(t.input)} → expected ${JSON.stringify(t.expected_output)}, actual ${JSON.stringify(res.actual ?? '')} → ${res.passed ? 'PASS' : 'FAIL'}`,
      );
    }
    push();
  }
  if (reveal) {
    push('### Appendix: hidden test data (educational reveal enabled — POST-ASSESSMENT material)');
    push();
    const hiddenRun = runs.filter((r) => r.kind === 'hidden').at(-1);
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
    push(
      '_Hidden test inputs and expected outputs are withheld from this report (educational reveal was disabled). Aggregate results and failure categories are in section 10._',
    );
    push();
  }

  // 9. Final submitted code
  push('## 9. Final Submitted Code');
  push();
  push('```cpp');
  push(row.final_code ?? '(no submission recorded)');
  push('```');
  push();

  // 10. Objective evaluation
  push('## 10. Objective Evaluation');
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
  push(`- **Compile attempts:** ${runs.length} (failures: ${runs.filter((r) => !r.compile_ok).length})`);
  push(`- **Visible test runs:** ${visibleRuns.length}`);
  push(`- **Time taken:** ${row.time_used_s != null ? `${Math.round(row.time_used_s)}s of ${config.durationMin * 60}s allowed` : 'n/a'}`);
  push(`- **Submission attempts:** ${row.attempts_used} of ${config.maxAttempts}`);
  push(`- **Hints revealed:** ${events.filter((e) => e.type === 'hint_requested').length}`);
  if (config.aiAssistanceEnabled) {
    push(
      `- **AI requests:** ${budget.requestsUsed} of ${config.aiMaxRequests}; **token consumption:** ${budget.usedTokens} of ${config.aiTokenBudget}${budget.estimatedTurns > 0 ? ` (${budget.estimatedTurns} turn(s) estimated)` : ''}`,
    );
    push(`- **Assistant replies blocked by answer protection:** ${assistantStats.blocked}`);
  }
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
    push(
      '_This objective score measures platform-observed outcomes. It is not a prediction of any official examination result. Subjective code quality and AI-collaboration quality are deliberately excluded here and are evaluated by the ChatGPT evaluator using sections 4–7 and 11._',
    );
  } else {
    push('No score recorded.');
  }
  push();

  // 11. AI collaboration analysis data
  push('## 11. AI Collaboration Analysis Data');
  push();
  push(
    '_Recorded evidence only — every figure below is derived from the platform\'s event/message logs. Counters that cannot be derived from recorded events are deliberately omitted rather than guessed; no psychological conclusions are drawn here._',
  );
  push();
  if (!config.aiAssistanceEnabled) {
    push('_AI assistance was disabled for this assessment — the candidate worked alone._');
    push();
  } else {
    push(`- Prompts sent by the candidate: ${userMessages.length}`);
    push(
      `- Follow-up prompts (after the first): ${userMessages.length > 0 ? userMessages.length - 1 : 0}`,
    );
    push(`- Assistant replies: ${assistantMessages.length}`);
    push(`- Replies blocked by answer protection: ${assistantStats.blocked}`);
    push(`- Replies containing code blocks: ${budget.codeGeneratedTurns}`);
    push(`- Explicit copy-to-editor insertions: ${insertEvents.length}`);
    push(
      `- Generated-but-never-inserted replies: ${assistantMessages.filter((m) => m.codeGenerated && !m.copiedToEditor).length}`,
    );
    push(`- Total tokens consumed: ${budget.usedTokens} of ${budget.totalTokens} (${budget.requestsUsed} requests)`);
    const failedRequests = events.filter((e) => e.type === 'assistant_request_failed').length;
    if (failedRequests > 0) push(`- Failed assistant requests (provider errors): ${failedRequests}`);
    push();
    push(
      'The evaluator should use this evidence — together with the conversation (section 5) and the code evolution (section 7) — to judge instruction quality, verification behaviour, and whether the candidate understood and owned the final solution.',
    );
    push();
  }

  // 12. Reference solution + explanation
  push('## 12. Reference Solution and Explanation');
  push();
  push(
    "> **ASSESSMENT-AUTHORITATIVE REFERENCE MATERIAL.** This section was intentionally excluded from the candidate's view during the assessment. It is included here for post-assessment review only.",
  );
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
  push('**Explanation of the intended approach and the problem’s key points**');
  push();
  const explanations = JSON.parse(q.bug_explanations_json) as { description: string; fix: string }[];
  if (explanations.length > 0) {
    // Debugging-type questions carry the planted-defect explanations (revealed here, post-assessment).
    push('_This is a DEBUGGING question — it was generated with a buggy starter and planted defect(s):_');
    push();
    for (const [i, e] of explanations.entries()) {
      push(`${i + 1}. ${e.description}`);
      push(`   - Fix: ${e.fix}`);
    }
  } else {
    push(
      '_This is a CODING question — there is no starter code and no planted defect. The intended approach above is the reference algorithm; the candidate’s submitted code is compared against it in section 10._',
    );
  }
  push();

  // 13. Questions for evaluator
  push('## 13. Questions for the ChatGPT Evaluator');
  push();
  push('Please analyse:');
  push();
  push('1. Did the candidate understand the problem — from their prompts, questions and edits?');
  push('2. Were their prompts to the AI precise, and did they guide the AI effectively toward a correct solution?');
  push('3. Did they catch AI errors, or did they blindly trust generated output? Where?');
  push('4. Do they understand the final submitted code — could they explain or defend it?');
  push('5. Did they validate their work (visible tests, edge cases) before and after integrating AI-generated code?');
  push('6. Were edge cases considered proactively, before/without being told about hidden tests?');
  push('7. Was token usage efficient given the budget and per-response caps? Was time managed well?');
  push('8. Did they distinguish the assistant\'s claims from actual execution evidence?');
  push('9. What problem-solving and AI-collaboration mistakes did they make, and at which points?');
  push('10. What should they practise next, based specifically on the evidence in this report?');
  push();

  // 14. Personalised improvement plan
  push('## 14. Personalised Improvement Plan');
  push();
  push('**Raw evidence for targeting practice:**');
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
    recs.add(
      'Compiler-error literacy: with ' +
        compileFailures +
        ' compile failures recorded, practise reading g++ diagnostics precisely (first error, caret position, template noise) before editing.',
    );
  }
  if (visibleRuns.length < 2) {
    recs.add(
      'Testing cadence: only ' +
        visibleRuns.length +
        ' visible test run(s) were made. Practise an earlier, more frequent verify-after-every-change loop.',
    );
  }
  const hintsUsed = events.filter((e) => e.type === 'hint_requested').length;
  if (hintsUsed > 0) {
    recs.add(
      `Independent reasoning: ${hintsUsed} hint(s) were used. Next time, attempt structured hand-tracing of one failing example before reaching for hints.`,
    );
  }
  if (config.aiAssistanceEnabled && assistantMessages.length > 0 && insertEvents.length === 0) {
    recs.add(
      'AI-output verification: generated code was produced but never explicitly inserted — practise reading generated code critically, testing it in small steps, and integrating it deliberately.',
    );
  }
  if (
    row.time_used_s != null &&
    config.durationMin > 0 &&
    row.time_used_s > 0.8 * config.durationMin * 60
  ) {
    recs.add(
      'Timeboxing: the candidate used most of the allotted time. Practise a fixed loop — reproduce → hypothesise → minimal fix → verify — with a hard cutoff for each hypothesis.',
    );
  }
  if (recs.size === 0) {
    push(
      '- No specific weaknesses detected from the recorded data. Continue with randomized mixed-topic drills at the next difficulty level.',
    );
  } else {
    let n = 1;
    for (const r of recs) {
      push(`${n}. ${r}`);
      n++;
    }
  }
  push();
  push(
    '**Request:** based on the raw evidence above (sections 5, 6, 7, 10 and 11) and your own analysis, propose a short, targeted exercise plan for this candidate — specific drills, not generic advice.',
  );
  push();
  push('---');
  push('_End of report. All data above was recorded by the AI-Assisted Coding Assessment Platform from this session._');

  return L.join('\n');
}