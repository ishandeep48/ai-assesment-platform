# Debugging Assessment Platform

![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)
![Node.js ≥ 22.13](https://img.shields.io/badge/Node.js-%E2%89%A522.13-339933)
![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6)

**Local-first web app for timed C++17 debugging assessments.** Generate a debugging
challenge with your own LLM server, fix the buggy starter code in a Monaco editor under a
countdown, and get scored transparently by a sandboxed runner — then export a self-contained
Markdown report with an evaluator prompt for a deeper ChatGPT review.

Everything runs on your machine: **no cloud, no accounts, no telemetry, no CDN.**

## Highlights

- **Three-stage question generation** — your LLM designs a concept, generates a strict-JSON
  challenge (buggy starter + tests), and the platform validates it in the sandbox before you
  ever see it. Works with any OpenAI- or Anthropic-compatible server, plus an offline `stub`
  provider for testing.
- **Sealed hidden tests** — hidden tests, the reference solution and scoring internals never
  reach the browser (or the AI assistant) before submission.
- **Sandboxed execution** — Docker → bubblewrap → opt-in insecure fallback, auto-detected and
  loudly flagged. User code never runs inside the server process.
- **Timed assessment loop** — run visible tests as often as you like, progressive hints that
  cost points, revise & resubmit, auto-submit on timeout.
- **AI assistant that doesn't do your job** — an optional, read-only C++ reference behind a
  context-aware guard (details below).
- **12-section Markdown report** — work history with diffs, scoring breakdown, reference
  solution + bug analysis, assistant usage, and an evaluator system prompt. Download it or
  copy it to your clipboard in one click (Windows and Linux).
- **History & analytics** — a filterable question archive and a server-side performance
  dashboard: completion rate, streaks, score trends, per-difficulty and per-topic
  breakdowns — all charts hand-rolled SVG & CSS.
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
*The AI-assistant pane open beside the editor — reference answers while you fix, never the fix itself.*

![Results in the dark theme](docs/screenshots/results-dark.png)
*Results — the score breakdown and the start of the 12-section report.*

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
   assistant or the educational reveal. Defaults are configurable in Settings.
2. **Generate** — a three-stage pipeline runs on your LLM: *ideation* (design the concept) →
   *generation* (strict-JSON challenge: buggy starter, visible + hidden tests, reference
   solution) → *validation* (the sandbox compiles the starter and runs the reference; the
   starter must fail ≥1 visible test — a logical bug, never a crash — and expectations are
   auto-repaired against real output). Rejected questions are regenerated with the errors fed
   back, and generation can be cancelled at any time.
3. **Workbench** — a resizable three-panel IDE: problem brief, Monaco editor over the
   test/output panel, and the optional assistant pane.
4. **Submit** — hidden tests run sealed; the score is computed from visible + hidden results,
   hints taken and time used.
5. **Report** — a self-contained 12-section Markdown document plus an evaluator system prompt
   you can paste into a fresh ChatGPT session.

### The assistant contract

The AI assistant (optional, per assessment) is a **read-only C++ reference**: it answers
syntax, standard-library, algorithm and error-message questions and neutrally explains what
your code does. It will **never help you reason toward the bug, reveal or confirm the bug or
its location, or write the fix** — finding it is your job. A **context-aware guard** reviews
every reply against your actual code and the problem (it never sees the secrets) and blocks
drafts that give the answer away or coach you toward it. The assistant never sees the
reference solution or hidden tests, and the model's internal reasoning never appears in the
chat. Its usage is recorded in the report.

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

> If your default Node.js is older than 22.13, use `nvm` or prepend a newer installation to
> your `PATH`.

## Configure your LLM server

Open **Settings** in the app:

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

- User code is never executed inside the server process — only inside the isolated sandbox
  (CPU / memory / time / output limits, filesystem and network restrictions).
- Hidden tests, the reference solution and scoring internals stay server-side until
  submission.
- API keys stay server-side; the only outbound calls are to your configured LLM endpoint.
- Full boundaries, guarantees and limitations: [`docs/SECURITY.md`](docs/SECURITY.md).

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

MIT © 2026 [Ishandeep48](https://github.com/Ishandeep48) — see [LICENSE](LICENSE).