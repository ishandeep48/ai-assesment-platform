# system_prompts.md — Handoff context for AI sessions working in this repo

> **PHASE 3 (2026-12-28): merged into the debugging platform + first-class assessment TYPE.** This
> folder (`../debugging-assessment-platform`, the git repo with the `origin` remote) is now the one
> unified platform. The two sibling repos were ~90% identical, so the coding platform's tree was
> merged in wholesale (first commit here), and an **assessment type** was added on top:
> `type: 'debugging' | 'coding'` on `AssessmentConfig` plus a dedicated `assessments.type` DB column
> (additive migration **V5**, backfilled from each stored question's starter — non-empty starter ⇒
> debugging). The New-assessment form now offers **Debugging** (a compilable starter with a planted
> logical bug is seeded into the editor; bug-tracing hints; the bug + fix are revealed in the report)
> or **Coding** (clean statement, EMPTY editor, approach hints). Type drives generation (per-type
> system/ideation prompts, per-type stub fixtures, and starter validation for debugging), the
> editor's initial state, the hints, the assistant's situation framing, and the report wording; the
> Dashboard and Question History show a **Type** column (history also filters by it). Default type
> is `coding` — flip `DEFAULT_CONFIG.type` in `shared/types.ts` to change it. Gates after phase 3:
> typecheck, 181 vitest, build, 38 Playwright e2e — all green. The notes below describe the coding
> platform's history; where they conflict with this addendum + the code, this addendum wins.

> **STATUS (2026-12-28): sync DONE, transformation DONE.** The folder was synced
> byte-identical from the reference (`../debugging-assessment-platform` @ `978a708`) and all
> gates were green at sync (typecheck, 142 vitest, 36 e2e). The section-5 transformation has
> then been implemented and committed in this folder (`git log` here is the work record;
> the reference repo remains the upstream baseline to diff against). Shipped: per-assessment
> assistant contract (`reference` / `collaborative`, default collaborative) with per-mode
> prompts + guards; token budget / per-response output cap / request cap with server-side
> enforcement, exhaustion events and honest actual-vs-estimated labelling; reasoning level
> (off/low/medium/high) applied as `reasoning_effort` on OpenAI-compatible endpoints with
> explicit warnings where the endpoint does not apply it; per-message conversation logging
> (usage, model, duration, code-generated, copy-to-editor attribution); workbench budget
> chip + usage line + explicit insert-into-editor; 14-section report
> (`ai_assisted_coding_assessment_*.md`). Gates after transformation: typecheck, 172 vitest,
> 37 Playwright e2e — all green; full workflow additionally verified end-to-end against the
> local Qwen model (`http://localhost:8082`, `qwen4-35b-a3b-iq4r`; seed the server with
> `LLM_REASONING_EFFORT=none` — that reasoning build otherwise burns the whole output budget
> on hidden reasoning and the provider reports it honestly). Run gates with:
> `export PATH="/home/electron/.local/share/pi-node/node-v22.23.2-linux-x64/bin:$PATH"`
> then `npm run typecheck && npx vitest run && npm run build && npx playwright test`.
>
> **PHASE 2 (same day): de-debugged + layout fixed, per the owner's direction.** The platform
> is now purely for **AI-assisted development** — there is no debugging variant: the question
> generator produces CLEAN challenges (statement + tests + reference solution; no buggy starter,
> no planted bug, no bug explanations), the workbench editor starts EMPTY, and the candidate
> writes the solution with the AI's help. Hints were repurposed from bug-tracing to progressive
> APPROACH hints (derived from the intended approach). The assistant contracts were re-balanced:
> the **read-only reference is now the MAIN mode** (it helps understand/build but never writes
> the solution nor judges the code — its prompt+guard were rewritten for this, bug language
> removed) and **collaborative is EXPERIMENTAL** (default mode setting = `reference`). The
> workbench layout bug was fixed. Root cause: `.app-shell` is an AUTO-height
> flex container (`min-height`, not `height`) and `.main` defaults to `flex: 1`
> (flex-basis 0), so `.main.full-bleed`'s explicit viewport height was silently
> overridden and main sized itself to its CONTENT — the whole page scrolled and
> the chat input / results pane sat below the fold. Fix: `flex: none` on
> `.main.full-bleed` (main now owns exactly `100dvh - topnav`), plus
> `min-height: 0` on `.chat-scroll`/`.pane-scroll` and a constrained
> `grid-template-rows: minmax(0, 1fr)` so each pane scrolls internally. Verified
> at 1280×800 / 1440×900 / 1024×768 / 820×900: no page scroll, chat input,
> editor and results pane all visible; regression-tested in
> `tests/e2e/assistant.spec.ts`. `docs/screenshots/*` regenerated for the
> de-debugged UI via `scripts/shots.mjs`. Gates after phase 2: typecheck,
> 174 vitest, build, 37 e2e — all green; re-verified end-to-end against the
> local Qwen model (clean generation, empty editor, reference-mode turn with
> budget charge, honest empty-editor submit, 14-section report). Where the
> original handoff below conflicts with this addendum, this
> addendum + the code win. The original handoff follows, unchanged.

> Written late 2025-12-28. Purpose: give a future AI session (or a new
> contributor) everything needed to (1) understand what this project is,
> (2) sync this folder with the reference implementation, and (3) transform
> this website into an **AI-assisted** coding assessment platform **by
> modifying the existing code — not by rebuilding from scratch**.
>
> As of this writing, no code changes have been made in this folder yet. The
> agreed order of work is: **sync first (section 2), then transform
> (section 5)**.

---

## 1. What this project is about

A **local-first web app for timed programming assessments** in which a human
candidate works with an AI coding assistant under **time, token and execution
constraints**. It is NOT a generic chatbot, NOT a basic code editor, and NOT a
simple ChatGPT wrapper — the object of evaluation is *how effectively the
human collaborates with the AI* while solving problems.

Two AI roles, strictly separated:

- **Role A — Assessment Question Generator.** Creates the challenge before the
  assessment starts (statement, constraints, I/O format, starter code,
  examples, visible + hidden tests, reference solution, expected complexity,
  difficulty, topic). It is never the assistant the candidate talks to.
- **Role B — the candidate's AI coding assistant.** Interacts during the
  assessment. It must **never** have access to hidden test cases, hidden
  expected outputs, the reference solution, the generator's private
  instructions, or private evaluation data. It operates only on what a normal
  candidate can see.

This separation is essential and the codebase already enforces it
*structurally*: the assistant's context is assembled exclusively from
candidate-visible fields (`formatProblemContext` / `buildAssistantContext` in
`server/assistant.ts`). Never widen that seam.

**Current product (reference repo):** a *debugging*-assessment variant — the
candidate fixes one logical bug in a buggy starter, and the assistant is a
**read-only C++ reference** that never helps reason toward the bug (a
deliberate, calibrated contract with a context-aware guard).

**This folder's goal:** the broader *AI-assisted* variant — the candidate
collaborates with a code-generating, debugging-capable assistant inside token,
request, and time budgets. The project prompt to run is in **section 5**.

Product invariants shared by both variants (keep all of them):

- Local-first: no cloud, no accounts, no telemetry; fonts/icons self-hosted.
- API keys stay on the server; the browser only sees whether a key is set.
- Hidden tests, reference solution and scoring never reach the browser or the
  assistant before submission.
- User code is never executed inside the Node process (sandbox ladder:
  docker → bubblewrap → opt-in insecure, loudly flagged).
- Transparent scoring; self-contained Markdown report with an evaluator
  system prompt for a fresh ChatGPT session.
- Dark-first, WCAG-AA UI (both themes, e2e-enforced contrast), and a real
  test culture: unit + integration + Playwright e2e.

## 2. Provenance & current state of THIS folder

- This folder is a **snapshot copy** of `../debugging-assessment-platform`
  (v0.3.0, copied ~Dec 27). The reference is the live git repo:
  `github.com/ishandeep48/assisted-debugging-platform`, branch `main`
  (HEAD at the time of writing: `ee9eb0e`).
- **This folder has no `.git`.** The reference does.
- The snapshot predates the reference's latest work. Measured gap
  (`diff -rq`, source only, 46 files differ or are missing):

  **Missing here (present in the reference):**
  - `web/pages/Landing.tsx`, `web/styles/landing.css`, `web/chrome.tsx` —
    the motion landing page + shared navbar chrome (ThemeToggle/SandboxChip)
  - `web/public/` — favicon (svg + 32px png + apple-touch-icon)
  - `docs/screenshots/` + updated `README.md` — README screenshots section
  - `prompts.md` — assistant/guard prompt documentation (gitignored in the
    reference, but valuable here)
  - `tests/e2e/account-data.spec.ts`, `tests/e2e/defaults.spec.ts`,
    `tests/e2e/editor-save.spec.ts`
  - `tests/integration/account-data.test.ts`

  **Differ here (reference is newer):**
  - `server/`: `assessments.ts`, `assistant.ts`, `index.ts`, `questions.ts`,
    `report.ts`, `settings.ts`, `llm/index.ts`, `llm/providers.ts`
  - `shared/types.ts`; all of `web/pages/*`; `web/App.tsx`, `web/api.ts`,
    `web/main.tsx`, `web/index.html`; `web/styles/app.css`,
    `web/styles/tokens.css`
  - All `tests/e2e/*.spec.ts`, `tests/integration/assistant.test.ts`,
    `tests/unit/assistant.test.ts`, `tests/unit/llm.test.ts`
  - `README.md`, `docs/SECURITY.md`, `.gitignore`

  **Behavioural gaps worth calling out (verify each against the reference
  before porting):**
  - Assistant contract: the snapshot still carries the OLD "Socratic tutor"
    prompt/guard. The reference moved to the "read-only C++ reference"
    contract with a context-aware guard that blocks reveals, reasoning-help
    and correctness-confirmation (live-calibrated 12/12).
  - Shell/routes: snapshot still has the sidebar shell on old routes
    (`/`, `/new`, …). The reference has the landing page at `/`, the app under
    `/app/*` behind a frosted-glass sticky navbar, with legacy redirects.
  - Also missing in the snapshot: configurable New-assessment defaults,
    Copy-Markdown button, thinking-block stripping
    (`stripInlineReasoning`), Clear Account Data, editor-rewind regression
    test — and possibly the generator's oracle/expectation auto-repair.

- **Sync first, transform second.** Copy the differing/missing files from the
  reference (or `git clone` it into a temp dir and copy across), then run the
  full gate (section 3) and confirm green *before* applying section 5. Do not
  hand-patch the snapshot to "catch up" — the reference is the source of
  truth. After syncing, consider `git init`-ing this folder so future work is
  trackable (the reference's history is a useful baseline to diff against).

## 3. Running & verifying (applies to both repos)

- Node **≥ 22.13** (the app uses `node:sqlite`). On this machine, prefix
  shell commands with:
  `export PATH="/home/electron/.local/share/pi-node/node-v22.23.2-linux-x64/bin:$PATH"`
- `npm install` → `npm run build` → `npm start` (built app on **:5177**), or
  `npm run dev` (tsx watch + vite on :5173 proxying `/api`).
- Gates before claiming anything is done:
  1. `npm run typecheck` (server + web + tests)
  2. `npx vitest run` (unit + integration; integration uses the stub LLM and
     the real sandbox, temp DB per suite)
  3. `npx playwright test` (e2e; boots its own server on **:5178** with a
     fresh `data/e2e` DB and the stub provider; system Chrome channel, no
     browser download needed on this machine)
- LLM configuration lives in the Settings page / env
  (`LLM_PROVIDER`, `LLM_HOST`, `LLM_PORT`, `LLM_BASE_URL`, `LLM_MODEL`,
  `LLM_API_KEY`, `LLM_TIMEOUT_MS`, `LLM_MAX_TOKENS`, `LLM_TEMPERATURE`,
  `LLM_REASONING_EFFORT`). The `stub` provider is the offline deterministic
  fixture used by every test. Works against any OpenAI- or
  Anthropic-compatible server, including a local Qwen (this machine's example:
  `http://localhost:8082`, model `qwen4-35b-a3b-iq4r`). Nothing is hardcoded.
- Sandbox: auto-detects docker → bubblewrap → opt-in insecure tier (loudly
  flagged). Run limits: ~2s CPU, 512 MB mem per execution (see
  `RUN_LIMITS` in `server/questions.ts` / `server/sandbox/`).

## 4. Architecture map (reference repo; this folder mirrors it after sync)

| Area | File(s) | What lives there |
| --- | --- | --- |
| HTTP + routes | `server/index.ts` | Express API, static serving + SPA fallback, `wrap()` error handler |
| DB | `server/db.ts` | SQLite (`node:sqlite`), schema, `PRAGMA foreign_keys = ON` |
| State machine | `server/states.ts` | Assessment statuses (IDLE/GENERATING/READY/IN_PROGRESS/SUBMITTED/…/EVALUATED/REPORT_GENERATED + CANCELLED) |
| Lifecycle | `server/assessments.ts` | Create/start/save/run/submit/finish, snapshots, hints, timeout sweep, `clearAccountData` |
| Generation | `server/questions.ts` | Three-stage pipeline (ideation → generation → sandbox validation), oracle = executed reference, expectation auto-repair, dedupe |
| Prompts (gen) | `server/llm/prompt.ts` | Generator system prompts + topic bank |
| LLM clients | `server/llm/providers.ts` | OpenAI/Anthropic/stub, `stripInlineReasoning`, model detection |
| Token budget | `server/tokens/` | `budgetedChat`, `inputBudgetFor`, usage tracking (actual vs estimated honesty) |
| Assistant | `server/assistant.ts` | Assistant system prompt(s), guard (`GUARD_SYSTEM_PROMPT`, `realGuard`, fail-open), `resolveAssistantReply` seam, transcript |
| Settings | `server/settings.ts` | LLM + app settings (defaults, hint penalty), env seeding |
| Report | `server/report.ts` | 12-section Markdown report + `EVALUATOR_SYSTEM_PROMPT` |
| Events/analytics | `server/events.ts`, `server/analytics.ts` | Event log, aggregate views |
| Sandbox | `server/sandbox/` | Backend ladder, isolated exec with rlimits |
| Shared | `shared/types.ts`, `shared/schemas.ts`, `shared/scoring.ts` | Types, zod schemas, scoring |
| Shell | `web/App.tsx`, `web/chrome.tsx`, `web/main.tsx` | Routes (landing + `/app/*` + legacy redirects), navbar, ThemeToggle/SandboxChip |
| Pages | `web/pages/` | Landing, Dashboard, NewAssessment, Workbench, Results, QuestionHistory, Performance, Settings |
| Styles | `web/styles/` | `tokens.css` (design tokens, both themes, reduced-motion), `app.css`, `landing.css` |
| API client | `web/api.ts` | Typed fetch wrapper |
| Tests | `tests/unit`, `tests/integration`, `tests/e2e` | vitest (node) + Playwright (chrome) |

## 5. THE TASK — modified project prompt

Everything below the line is the project prompt, **modified for this repo**:
it turns the existing website into an AI-assisted platform by *modifying* it.
Run it as-is against this folder, after the section-2 sync. It is
self-contained: a future session needs nothing else beyond sections 1–4 above.

---

# PROJECT: TRANSFORM THIS SITE INTO AN AI-ASSISTED CODING ASSESSMENT SIMULATOR

You are acting as a Senior Full-Stack Engineer, AI Systems Architect,
Assessment Designer and Developer Productivity Engineer.

**Transform the existing, working platform in this repository into a complete,
working, local-first AI-Assisted Coding Assessment Platform.** This application
must simulate a constrained AI-assisted software development assessment.

It is NOT a generic chatbot, NOT a basic code editor and NOT a simple ChatGPT
wrapper. The primary objective is to evaluate how effectively a human candidate
collaborates with an AI coding assistant to solve programming problems under
time, token and execution constraints.

**Inspect the existing project directory before implementing anything. This is
a MODIFY task, not a rebuild.** The codebase already provides: a validated
question-generation pipeline, a sandboxed execution ladder, a three-panel
workbench with Monaco, an assistant pane with a guard, token-budget plumbing,
SQLite persistence with snapshots/events, scoring, a 12-section Markdown report
with an evaluator prompt, a dark-first WCAG-AA UI with a landing page, and a
full unit/integration/e2e test suite. **Preserve existing useful code and
architecture.** Prefer extending an existing module over adding a parallel one;
prefer one new concept over three small ones.

Do not stop after generating a design or plan. Implement, run, test and verify
the application. Do not claim success for untested features. If a provider
feature is unsupported, report that limitation clearly (a warning in the UI,
not a silent no-op).

## 1. CORE CONCEPT

The platform has two separate AI roles.

### Role A: Assessment Question Generator

Creates the coding challenge before the assessment starts: problem statement,
constraints, I/O format, starter code, public examples, visible test cases,
hidden test cases, reference solution, expected complexity, difficulty, topic.
This AI is NOT the coding assistant available to the candidate.

**Already implemented** — `server/questions.ts` three-stage pipeline
(ideation → generation → sandbox validation) with the executed reference
solution as the single oracle and expectation auto-repair. Keep it; extend only
where section 4 below demands.

### Role B: Candidate's AI Coding Assistant

The AI the candidate interacts with during the assessment. It must:

- Understand the candidate's instructions.
- Explain programming approaches.
- Generate code when requested.
- Analyse existing code.
- Identify bugs.
- Suggest improvements.
- Help with testing.
- Respond to follow-up questions.

It must NOT have access to: hidden test cases, hidden expected outputs, the
reference solution, the assessment generator's private instructions, or private
evaluation data. It operates only on candidate-visible information.

**Already enforced structurally** — keep the existing context seam
(`formatProblemContext` + `buildAssistantContext`: problem fields, chat
history, candidate-supplied code — nothing else). The section-7 contract swap
changes what the assistant SAYS, never what it can SEE.

## 2. TECHNOLOGY STACK

Already satisfied — do not migrate: React + TypeScript (Vite), Node +
TypeScript (tsx), Monaco editor, SQLite via `node:sqlite`, OpenAI-compatible +
Anthropic-compatible + stub LLM providers, isolated code execution.

Keep configurable (Settings page + env): LLM base URL/host/port, model id, API
key (backend-only), max context/input tokens, max output tokens, temperature,
request timeout, thinking/reasoning level where supported — **and add** the
assessment token-budget knobs of section 6. Do not hardcode any endpoint or
model; the intended backend is a local Qwen model behind an OpenAI-compatible
server. No external cloud AI services. Credentials stay on the backend.

## 3. ASSESSMENT CONFIGURATION

Before starting, allow configuration of: difficulty (Easy/Medium/Hard),
language (C++17 initially), problem category, assessment duration, **total AI
token budget**, **maximum output tokens per AI response**, **maximum number of
AI requests**, **AI reasoning level (Off/Low/configurable)**, **AI assistance
mode**, maximum code submissions, visible test count, hidden test count.

Sensible defaults: C++17, Medium, 30 minutes, AI thinking Off or Low (endpoint
support dependent), token budget configurable, per-response limit configurable,
3 visible tests, 5–10 hidden tests.

**Mapping:** extend `web/pages/NewAssessment.tsx` (config form),
`shared/schemas.ts` (zod), `server/assessments.ts` (persist on the assessment
row), and the settings defaults mechanism (`defaultAiAssistance` pattern in
`server/settings.ts` + `web/pages/Settings.tsx`). Several knobs already exist
(difficulty, counts, duration, AI on/off, reveal); add the budget/mode/reasoning
ones. Do not claim these settings exactly match any company's official
assessment environment.

## 4. QUESTION GENERATION

Generate realistic programming challenges across the existing topic bank
(arrays, strings, hash maps, sorting, searching, two pointers, sliding window,
prefix sums, greedy, basic DP, stack/queue, linked lists, trees, graph
traversal). Prefer practical tasks over academic puzzles.

Every question must contain: title, difficulty, statement, input format, output
format, constraints, examples, starter code where appropriate, visible tests,
hidden tests, reference solution, expected time + space complexity, topic tags.

**Already implemented** — keep the validation rules exactly: run the reference
against all tests (the executed reference IS the oracle), auto-repair
expectations against real output, reject malformed/crashing/hanging questions
and regenerate with the errors fed back (≤3 attempts). The starter must compile
and fail ≥1 visible test — a logical bug, never a crash.

## 5. ASSESSMENT INTERFACE

Three-panel interface — **already exists** (`web/pages/Workbench.tsx`: problem
brief | editor + test/output | assistant pane). Keep the layout and the
full-bleed workbench route.

- **Panel A (problem):** title, description, constraints, I/O, examples, time
  remaining — accessible throughout. Exists; keep.
- **Panel B (editor):** Monaco, C++17 highlighting, line numbers, auto-indent,
  find, undo/redo, run, reset, copy/paste, unsaved-change indication. Exists;
  keep. The candidate writes code independently or pastes AI-generated code.
- **Panel C (assistant):** chat with history, user/AI messages, code blocks,
  loading state, error handling — exists (inline-Markdown rendering included).
  **Add:** a per-response token-usage line (section 6) and a **copy-to-editor
  action** on AI code blocks. The assistant must NOT automatically overwrite
  the editor — insertion is always an explicit candidate action (button →
  editor insert, recorded per section 8). Code-context sharing already exists
  (latest editor code + problem go into the assistant context); keep it.

## 6. TOKEN AND REASONING CONTROLS

One of the most important features — simulate a constrained assessment.

**Already exists:** `server/tokens/` (`budgetedChat`, `inputBudgetFor`, usage
recording that distinguishes ACTUAL provider usage from ESTIMATES and labels
estimates as estimates — preserve that honesty), and a per-call
`maxTokens`/`reasoningEffort` plumbing.

**Add:**
- **Total token budget** per assessment (config §3): track input tokens, output
  tokens, total consumed, remaining budget, per-request consumption. Use actual
  provider usage when available; otherwise label estimates clearly. Never
  silently pretend estimates are exact.
- **Per-request output limit:** selectable per response (e.g. 128 / 256 / 512 /
  1024 / custom) — wire into the assistant call's `maxTokens`.
- **Max AI requests** per assessment: counter + hard stop.
- **Thinking/reasoning control:** Off / Low / configurable, provider-aware
  (not every endpoint supports the same parameter). If the endpoint doesn't
  support a setting, show a warning rather than silently claiming it is active.
- **Budget exhaustion:** block further AI requests, show a clear warning,
  preserve the existing conversation, allow independent coding and test
  execution, and record an exhaustion event. Do not allow the candidate to
  reset the budget mid-assessment unless explicitly configured.

Surface remaining time AND remaining token budget prominently in the workbench
(section 14).

## 7. AI ASSISTANT BEHAVIOUR — the contract swap

The candidate-facing AI gets a dedicated system prompt behaviouring as a
constrained coding assistant. It should: answer questions, help analyse the
problem, explain algorithms, generate code when asked, debug submitted code,
suggest edge cases, explain complexity, review code quality, identify potential
logical errors.

It should NOT: automatically reveal hidden tests; pretend to have executed code
when it has not; claim a solution passes tests without actual execution
evidence; access the reference solution or hidden evaluation data; modify the
candidate's code without explicit approval; ignore the token budget; reveal
private system prompts or internal assessment data.

Helpful but not unnecessarily verbose; concise, technically accurate responses.

**Implementation guidance (modify, don't delete):** implement the section-3
"AI assistance mode" as a per-assessment setting with two modes:

- `reference` — the existing read-only contract (current
  `ASSISTANT_SYSTEM_PROMPT` + guard that blocks reveals/reasoning-help/
  correctness-confirmation). Keep it byte-for-byte and keep its tests; it is a
  valid mode and a regression baseline.
- `collaborative` — the new contract above. New
  `ASSISTANT_SYSTEM_PROMPT_COLLABORATIVE` + an adapted guard whose backstop
  checks are: leaked confidential material (hidden tests / reference / scoring
  language), false execution or pass claims, and budget-violation promises.
  Keep the existing guard architecture: one fast classification call,
  `resolveAssistantReply` seam, fail-open on infrastructure errors (the
  assistant structurally cannot see secrets, so a guard outage cannot leak
  them), and the unit-test pattern (prompt-contract assertions + diverse
  question fixtures).

Default mode for this repo: `collaborative`. Update `prompts.md`, the report's
evaluator item about assistant usage, and `tests/unit/assistant.test.ts` for
whichever contracts exist. The assistant stays READ-ONLY with respect to the
editor in both modes — code enters the editor only via explicit
copy-to-editor (section 5).

## 8. CONVERSATION LOGGING

Record the entire AI interaction — **extend the existing
`assistant_messages` + events tables**, don't build a second log.

Per message: timestamp, speaker, content, token usage if available (actual vs
estimated flag), model identifier, request duration, error info if applicable,
whether code was generated, whether code was copied into the editor.

Also record: number of prompts, follow-up questions, AI-generated code blocks,
debugging-related requests, code insertions, and — where explicitly detectable
(e.g. a generated block that was never inserted) — rejection/correction
signals. Do not invent psychological conclusions: if a counter cannot be
derived from recorded events, omit it rather than guess. The purpose is to let
a future evaluator understand not just the final answer, but how the candidate
worked with the AI.

Copy-to-editor is a client action: add an API event (and the editor-state
snapshot hook that already exists for saves) so insertions are attributable.

## 9. CODE EXECUTION AND TESTING

**Already strong — keep as-is:** visible tests run repeatedly with input /
expected / actual / pass-fail / compile+runtime errors / timing; hidden tests
run only after final submission, never reach the frontend, the assistant
context, or browser logs; post-submission shows hidden passed/failed + score.

Add: failure-category breakdown on the results page if not already present
(extend `shared/scoring.ts` output + `web/pages/Results.tsx`). Keep reference
solution and test data backend-only.

## 10. SECURITY

**Already implemented — keep every layer:** user code never executes in the
Node process; isolated sandbox with CPU/memory/timeout/output limits,
filesystem + network restrictions, process limits, post-run cleanup; no secrets
or env vars exposed to executed programs; timeout is not the only measure;
guarantees and limitations documented in `docs/SECURITY.md` (update it for any
new execution surface).

## 11. ASSESSMENT WORKFLOW

State machine — **already exists** (`server/states.ts`):
CONFIGURATION → GENERATING_QUESTION → READY → IN_PROGRESS → SUBMITTED →
RUNNING_HIDDEN_TESTS → EVALUATED → REPORT_GENERATED (+ CANCELLED).

On start: freeze the question, start the timer, initialise the AI token budget,
start conversation logging, record the initial editor state (snapshot).
During: record prompts, responses, editor changes (snapshots), test runs, token
usage, time remaining. At submission: freeze final code, stop further AI
requests, run hidden tests, calculate score, generate the report. The final
code stays immutable in the report even if the editor later changes (already
true — the report reads the frozen submission).

Add: budget-initialisation + exhaustion events; assistant requests blocked once
budget or request-count is exhausted (mid-`IN_PROGRESS`, not a new top-level
state).

## 12. EVALUATION FRAMEWORK

Distinguish objective and subjective evaluation — extend what exists
(`shared/scoring.ts`, report, analytics).

Objective: compilation success, visible + hidden test results, functional
correctness, runtime, memory, token consumption, time taken, AI request count,
submission count. (Mostly recorded already.)

Subjective evidence: prompt clarity, problem understanding, communicating
requirements, guiding the AI, recognising incorrect AI output, correcting
mistakes, testing generated code, independent reasoning, time management,
efficient use of limited tokens. Record evidence; do not auto-assign subjective
scores from prompt length or message counts, and never reward verbose prompts
for being long. Judge whether instructions were EFFECTIVE and whether the
candidate understood the resulting implementation.

## 13. MARKDOWN REPORT GENERATION

Mandatory — **extend `server/report.ts`** (existing: 12-section self-contained
report + evaluator system prompt). Restructure/extend to:

1. **Instructions for ChatGPT Evaluator** — adapt the existing
   `EVALUATOR_SYSTEM_PROMPT` (it already demands: strict technical-interviewer
   stance, no invented events, objective vs subjective separation, evaluate the
   HUMAN candidate not the local LLM's intelligence). Ensure it asks ChatGPT to
   analyse the whole assessment: problem, every important prompt, AI responses,
   final code, change/test history, where AI was used effectively, where the
   candidate blindly trusted AI, whether the candidate understood the generated
   solution, instruction quality, edge cases, test-driven problem solving,
   token efficiency, time management, claims vs actual execution results, and
   concrete recommendations.
2. **Assessment Metadata** — date, duration, difficulty, language, topic, model
   id, endpoint type, token budget, actual usage (estimate-labelled where
   estimated), reasoning config, assistance mode. No API keys or secrets.
3. **Original Problem Statement** — complete.
4. **Candidate's Initial Approach** — initial prompts + initial editor snapshot.
5. **Complete AI Conversation** — every message chronologically, code blocks
   and formatting preserved, nothing important truncated, per-message usage.
6. **Token Usage** — input/output/total/remaining, request count, per-request
   usage where available; estimates marked.
7. **Code Evolution** — initial state, significant changes (snapshot diffs),
   AI-generated blocks, candidate modifications, copy-to-editor events, final
   code; timestamps wherever possible.
8. **Test Execution History** — compile attempts, visible runs with expected/
   actual/pass-fail/runtime. NEVER hidden inputs or expected outputs.
9. **Final Submitted Code** — complete, frozen.
10. **Objective Evaluation** — the objective numbers of section 12.
11. **AI Collaboration Analysis Data** — the recorded evidence of section 12
    (no invented psychology).
12. **Reference Solution and Explanation** — implementation + algorithmic
    explanation, clearly marked POST-ASSESSMENT material.
13. **Questions for ChatGPT Evaluator** — did the candidate understand the
    problem; were prompts precise; did they guide the AI effectively; did they
    catch AI errors; do they understand the final code; did they validate; were
    edge cases considered; was token usage efficient; was time managed; what
    should improve.
14. **Personalised Improvement Plan** — raw evidence + a request for targeted
    exercises.

Suggested filename: `ai_assisted_coding_assessment_YYYY-MM-DD_HH-mm.md`. The
file must be self-contained: a fresh ChatGPT conversation must understand the
assessment without the platform.

## 14. USER INTERFACE

Pages already exist: Dashboard, New-assessment config, active assessment
(workbench), conversation history (assistant transcript), code execution panel,
results, assessment/question history, performance analytics, settings — plus
the landing page and glass navbar. Keep the design language (dark-first
tokens, frosted glass, motion with reduced-motion fallbacks, WCAG AA both
themes, e2e contrast audit).

Add/extend: remaining time AND remaining token budget prominently in the
workbench header; a token-usage display that is easy to understand (per-request
+ cumulative + remaining; extend `web/pages/Performance.tsx` or add a panel);
assistant-pane additions of section 5 (usage line, copy-to-editor). Keep the
assessment interface professional and minimal.

## 15. PERSISTENCE AND RECOVERY

**Already implemented — keep:** config, question, conversation, editor
snapshots, test history, token usage, final submission, evaluation results and
reports persist in SQLite; in-progress assessments survive restarts (state
machine + timeout sweep auto-submit). Never silently reset the token budget or
discard an existing conversation. New: persist budget counters + exhaustion
events + copy-to-editor events with the same care.

## 16. ACCEPTANCE CRITERIA

Complete only when ALL hold (most are already true after sync — verify, don't
assume):

1. The application runs locally. ✓existing
2. The LLM endpoint is configurable. ✓existing
3. A separate question generator creates valid questions. ✓existing
4. The candidate-facing AI can collaborate (generate/debug/review on request).
   **new — section 7**
5. The AI cannot access hidden tests or reference solutions. ✓existing
   (structural — re-verify after the contract swap)
6. Token budgets are enforced. **new — section 6**
7. Output token limits work. **new — section 6**
8. Thinking configuration is applied where supported, warned otherwise.
   **new — section 6**
9. The editor works. ✓existing
10. Code can be executed safely. ✓existing
11. Visible tests work. ✓existing
12. Hidden tests are protected until submission. ✓existing
13. Conversation logging is complete (incl. usage/duration/model/errors).
    **extended — section 8**
14. Editor changes are recorded. ✓existing (snapshots) + copy-to-editor
    **new**
15. Final code is frozen at submission. ✓existing
16. Results are calculated. ✓existing
17. Markdown report generation works. ✓existing → **extended to 14 sections**
18. The report contains the future ChatGPT evaluator system prompt.
    ✓existing → updated
19. Previous assessments can be reopened. ✓existing
20. All critical workflows have automated tests. ✓existing culture — every new
    behaviour above ships with tests (unit for pure logic/contracts,
    integration for budget + logging, e2e for the workbench flows).

## 17. DEVELOPMENT WORKFLOW

1. Inspect this repository AND the reference (`../debugging-assessment-platform`).
2. Sync from the reference (section 2 of this file); gate green.
3. Design the schema deltas: assistance mode, budget knobs, new event/message
   fields (zod + SQLite migrations that keep old DBs readable).
4. Extend backend APIs + persistence (budgets, modes, logging depth).
5. Extend the frontend (config form, workbench budget display, assistant pane
   usage line + copy-to-editor).
6. Integrate token + reasoning controls (provider-aware, honest warnings).
7. Implement conversation-logging depth + copy-to-editor attribution.
8. Verify execution safety + hidden-test sealing are untouched (re-run the
   security-sensitive integration tests).
9. Extend evaluation + the 14-section report.
10. Run the full gate (typecheck + vitest + playwright) and verify the complete
    workflow end-to-end with the stub provider, then with a real local model.

Do not claim success for untested features. If a provider feature is
unsupported, report that limitation clearly. Prioritise reliability, assessment
integrity and accurate logging over decorative features.

### Preserve list (do not remove or weaken)

- Sandbox ladder + limits + `docs/SECURITY.md` boundaries.
- Hidden-test sealing (server-only until submission).
- The oracle-based generation validation + expectation auto-repair.
- The assistant context seam (candidate-visible fields only).
- Token-usage honesty (actual vs estimated labelling).
- The fail-open guard philosophy + `resolveAssistantReply` seam + test patterns.
- Dark-first design tokens, reduced-motion support, e2e contrast audit.
- The test suite as a living contract — extend it, never delete coverage.