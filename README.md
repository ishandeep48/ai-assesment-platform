# AI-Assisted Assessment Platform

![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)
![Node.js ≥ 22.13](https://img.shields.io/badge/Node.js-%E2%89%A522.13-339933)
![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6)

**Local-first web app for timed, AI-assisted C++17 assessments.** Generate a programming
challenge with your own LLM server — as a **debugging** task (find and fix a planted bug in a
starter program) or a **coding** task (write the solution from scratch) — then solve it in a
Monaco editor with a guarded AI assistant at your side, under a countdown and a token budget,
and get scored transparently by a sandboxed runner. Export a self-contained Markdown report
with an evaluator prompt for a deeper ChatGPT review.

Everything runs on your machine: **no cloud, no accounts, no telemetry, no CDN.**

## Highlights

- **Two assessment types** — pick **Debugging** (a compilable starter with a planted logical
  bug; find and fix it) or **Coding** (a clean statement; write from scratch). The type drives
  generation, the editor's initial state, the hints and the report wording, and shows as a
  column in the dashboard and question history.
- **Three-stage question generation** — your LLM designs a concept, generates a strict-JSON
  challenge (statement, tests, reference solution — plus a buggy starter and planted bug for
  the debugging type), and the platform validates it in the sandbox before you ever see it.
  Works with any OpenAI- or Anthropic-compatible server, plus an offline `stub` provider for
  testing.
- **Sealed hidden tests** — hidden tests, the reference solution and scoring internals never
  reach the browser (or the AI assistant) before submission.
- **Sandboxed execution** — Docker → bubblewrap → opt-in insecure fallback, auto-detected and
  loudly flagged. User code never runs inside the server process.
- **Timed assessment loop** — run visible tests as often as you like, progressive hints that
  cost points, revise & resubmit, auto-submit on timeout.
- **AI assistant, two contracts** — an optional assistant per assessment: the main *read-only*
  C++ reference (helps you understand and build — never writes your solution) and the
  experimental *collaborative* assistant (also generates, debugs and reviews code on request).
  Both sit behind a context-aware guard, work inside a configurable token budget / request
  cap, and can never see hidden tests or the reference solution.
- **14-section Markdown report** — full AI conversation with per-message token usage, code
  evolution with diffs, scoring breakdown, collaboration analysis, reference solution +
  explanation, and an evaluator system prompt. Download it or copy it to your clipboard in
  one click (Windows and Linux).
- **History & analytics** — a filterable question archive (with a type filter) and a
  server-side performance dashboard: completion rate, streaks, score trends, per-difficulty
  and per-topic breakdowns — all charts hand-rolled SVG & CSS.
- **Refined UI** — a dark-first workstation aesthetic (Linear / Vercel / Raycast inspired)
  with a polished light theme, WCAG AA contrast in both themes, self-hosted Inter +
  JetBrains Mono, and motion that honours `prefers-reduced-motion`.

## Screenshots

Dark is the default identity; the light theme gets the same care.

![Landing page in the dark theme](docs/screenshots/landing-dark.png)
*The landing page — the pitch, the end-to-end loop, and the assistant's ground rules.*

![Workbench in the dark theme](docs/screenshots/workbench-dark.png)
*The workbench — problem brief, Monaco editor with the fix applied, 2/2 visible tests passing.*

![Workbench with the AI assistant pane open](docs/screenshots/workbench-assistant-dark.png)
*The AI-assistant pane open beside the editor — collaboration or reference help, inside the token budget, never the sealed answers.*

![Results in the dark theme](docs/screenshots/results-dark.png)
*Results — the score breakdown and the start of the 14-section report.*

![Dashboard in the dark theme](docs/screenshots/dashboard-dark.png)
*Dashboard — assessments in flight and completed.*

![Landing page in the light theme](docs/screenshots/landing-light.png)
*The same landing page in the light theme.*

## How it works

```mermaid
flowchart LR
    A[Configure] --> B[Generate + validate]
    B --> C[Timed workbench]
    C --> D[Submit]
    D --> E[Score + report]
```

1. **Configure** — pick difficulty, test counts and duration; optionally enable the AI
   assistant (read-only reference — the main mode — or the experimental collaborative mode),
   its token budget / per-response cap / request limit / reasoning level, or the educational
   reveal. Defaults are configurable in Settings.
2. **Generate** — a three-stage pipeline runs on your LLM: *ideation* (design the concept) →
   *generation* (strict-JSON challenge: statement, visible + hidden tests, reference
   solution) → *validation* (the sandbox runs the reference solution as the single oracle on
   every test; expectations are auto-repaired against its real output). Rejected questions
   are regenerated with the errors fed back, and generation can be cancelled at any time.
3. **Workbench** — a resizable three-panel IDE: problem brief, Monaco editor (which starts
   EMPTY — you write the solution) over the test/output panel, and the optional assistant
   pane.
4. **Submit** — hidden tests run sealed; the score is computed from visible + hidden results,
   hints taken and time used.
5. **Report** — a self-contained 14-section Markdown document plus an evaluator system prompt
   you can paste into a fresh ChatGPT session.

### The assistant contracts

The AI assistant (optional, per assessment) runs under one of two contracts:

- **Read-only reference** (main mode): it helps you understand the problem, C++ syntax,
  concepts, algorithms and error messages, and neutrally explains what code does — but it
  will **never write your solution and never judge your code**. The AI helps; the program is
  yours to write.
- **Collaborative** (experimental): it also **generates code on request**, debugs and reviews
  your code, and suggests edge cases — inside the assessment's token budget. It never claims
  to have run your code, never claims a solution passes, and never edits your buffer:
  generated code enters the editor only when you explicitly click *Insert into editor*
  (recorded as an event).

A **context-aware guard** reviews every reply against your actual code and the problem (it
never sees the secrets) and blocks drafts that violate the active contract. The assistant
never sees the reference solution or hidden tests in either mode, and the model's internal
reasoning never appears in the chat. Usage (tokens, requests, blocks, insertions) is
recorded per message and summarised in the report.

### Routes

| Route | Page |
| --- | --- |
| `/` | Landing |
| `/app` | Dashboard |
| `/app/new` | New assessment |
| `/app/assessment/:id` | Workbench |
| `/app/results/:id` | Results |
| `/app/history` | Question history |
| `/app/analytics` | Performance analytics |
| `/app/settings` | Settings |

Legacy URLs (`/new`, `/history`, `/analytics`, `/settings`, `/assessment/:id`,
`/results/:id`) redirect into `/app/*`.

## Quick start

**Requirements:** Node.js ≥ 22.13 (uses built-in `node:sqlite`), g++ (C++17), and a sandbox
backend — Docker or bubblewrap (an opt-in insecure fallback exists for machines with
neither, loudly flagged).

```bash
npm install
npm run build      # build the SPA into web/dist
npm start          # API + app on http://localhost:5177
```

Dev mode with hot reload: `npm run dev` — Vite on :5173, API proxied from :5177.

On first run, open the app and **create your account** — the first account becomes the
administrator and owns the LLM / scoring settings; later accounts are isolated users.

> If your default Node.js is older than 22.13, use `nvm` or prepend a newer installation to
> your `PATH`.

### Run with Docker

No Node.js or g++ on the host? The image bundles everything (Node 22, g++, bubblewrap):

```bash
docker compose up --build    # -> http://localhost:5177
```

Data persists in the `app-data` volume. `LLM_BASE_URL` defaults to `host.docker.internal`
(a host-local model); a remote LLM needs its routable address — see the comments in
`docker-compose.yml`. The first account registered becomes the admin. It serves plain HTTP —
read the deployment caveats in [`docs/SECURITY.md`](docs/SECURITY.md) before exposing it.

## Configure your LLM server

Settings are **per account** — each user configures (and is limited to) their own LLM endpoint,
key and model, layered over the instance default. Open **Settings** in the app:

1. Pick a dialect — **OpenAI-compatible** (Ollama, LM Studio, vLLM, OpenRouter, …) or
   **Anthropic-compatible** — and enter a host + port (or a full base URL).
2. Click **Detect models** and pick one (or type a custom model ID).
3. **Test connection** to verify.

API keys never leave the server — the browser only learns whether a key is set. For reasoning
models, set **Reasoning effort** to `none`; otherwise they can burn the whole token budget and
return no answer. Environment-variable seeding is available — see
[`.env.example`](.env.example).

## Your data

Everything lives in a local SQLite database (`data/`). **Settings → Account data** can
permanently wipe every assessment, run, snapshot, score and assistant chat — behind an
explicit confirmation. LLM settings, scoring policy and theme are kept.

## Security

- **Accounts & isolation** — username/password sign-in (scrypt-hashed passwords, httpOnly
  sessions) with per-user data isolation: every assessment belongs to one account and no
  user can read or change another's. The first account registered becomes the admin. Every
  user gets isolated assessments, analytics and a profile — plus their own **Settings** (LLM
  provider/key/model, scoring policy, defaults), stored per account.
- User code is never executed inside the server process — only inside the isolated sandbox
  (CPU / memory / time / output limits, filesystem and network restrictions).
- Hidden tests, the reference solution and scoring internals stay server-side until
  submission.
- Each account's API key is stored server-side (per user, masked in API responses); the only
  outbound calls are to your configured LLM endpoint, which is guarded against SSRF
  (cloud-metadata / link-local targets refused; local, LAN and tailnet LLMs allowed).
- Defensive HTTP headers on every response (CSP locked to the self-hosted bundle, frame
  embedding denied, `nosniff`) and `/api` rate limiting (default 2000 req / 5 min / IP,
  configurable via `DAP_RATE_LIMIT_MAX` / `DAP_RATE_LIMIT_WINDOW_MS`).
- Opt-in data retention (`DAP_RETENTION_DAYS`) can auto-delete old completed assessments;
  it is off by default, so nothing is ever deleted unless you ask.
- Full boundaries, guarantees and limitations — including caveats for exposing this beyond
  localhost: [`docs/SECURITY.md`](docs/SECURITY.md).

## Development

| Command | Purpose |
| --- | --- |
| `npm run dev` | dev servers (API :5177 + Vite :5173) |
| `npm run build` | build the SPA |
| `npm start` | production server (API + SPA, :5177) |
| `npm test` | unit + integration tests (integration needs a sandbox) |
| `npm run test:e2e` | Playwright end-to-end suite (expects `web/dist`) |
| `npm run typecheck` | `tsc --noEmit` (server + web + tests) |

The test suite is a living contract: unit tests pin the prompt and guard behaviour,
integration tests drive the stub LLM against the real sandbox, and Playwright verifies the
rendered UI in both themes — including a WCAG contrast audit.

## Notes

Scores are platform metrics, not predictions of any official examination result; subjective
quality is left to the report's ChatGPT evaluator.

## License

MIT © 2026 [ishandeep48](https://github.com/ishandeep48) — see [LICENSE](LICENSE).