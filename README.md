# Debugging Assessment Platform

Local-first web app for **timed C++17 debugging assessments**. It generates a debugging
challenge with **your own LLM server** (buggy starter code + tests), you fix the code in a
Monaco editor against visible tests under a countdown, and the platform evaluates your
submission in a **sandboxed runner**, scores it transparently, and exports a
self-contained **Markdown report** with an evaluator prompt for a fresh ChatGPT session.
Everything runs on your machine — no cloud, no accounts, no telemetry.

## The interface

A dark-first **developer workstation** (Linear / Vercel / Raycast inspired): deep-charcoal
surfaces, one electric-violet accent used sparingly, and Inter + JetBrains Mono
**self-hosted locally** (no CDN, works offline). A motion landing page lives at `/`; the app
itself sits behind a sticky frosted-glass **top navbar** — Dashboard (`/app`), the assessment
flow (configure → workbench → results), a filterable **Question History**, a **Performance**
analytics dashboard, and Settings — with the legacy URLs (`/new`, `/history`, `/analytics`,
`/settings`, `/assessment/:id`, `/results/:id`) redirected into `/app/*`. The assessment workspace
itself is a resizable three-panel IDE — problem brief on the left, Monaco editor over a
test/output panel in the center, and an optional AI-assistant pane on the right. A refined
light theme is included, and all motion honours `prefers-reduced-motion`.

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

## What it does

- **Question generation** — a three-stage pipeline on your LLM (OpenAI- or Anthropic-compatible,
  any host/port, plus an offline `stub` provider): it first **designs the concept** (ideation),
  then **generates** a strict-JSON challenge (buggy starter + tests) from it, then **validates it
  in the sandbox** — the starter must compile and fail ≥1 visible test (logical bug, never a
  crash), and the reference solution must pass every test. Rejected questions are regenerated with
  the errors fed back. The workbench shows live per-stage progress (spinner → tick, “fixing…”
  during the auto-repair loop), and you can **cancel generation at any time** — the in-flight LLM
  request is aborted immediately and the assessment moves to a distinct *cancelled* state you can
  retry.
- **Sealed hidden tests** — hidden tests run only after you submit; nothing leaks to the
  browser beforehand.
- **Sandboxed execution** — auto-detects the strongest backend: Docker → bubblewrap →
  opt-in insecure fallback (loudly flagged). Boundaries: [`docs/SECURITY.md`](docs/SECURITY.md).
- **Timed loop** — run visible tests as often as you like, reset to starter, progressive
  hints (each costs points), multi-attempt revise & resubmit, auto-submit on timeout.
- **AI assistant (optional, per assessment)** — a read-only **C++ reference** that answers syntax,
  standard-library, algorithm and error-message questions and neutrally explains what your code does —
  but it will **never help you reason toward the bug, and never reveal, identify, confirm, or point out
  the bug, its location, or the fix**, and never hands over a complete solution. A **context-aware
  guard** reviews every reply against the candidate's actual code and the problem (it never sees the
  secrets) and blocks any draft that gives the answer away or coaches you toward it. It never sees the
  reference solution or hidden tests, the model's internal reasoning never appears in the chat, and its
  usage is recorded in the report.
- **Report** — a 12-section Markdown document: work history with diffs, test history, results,
  scoring breakdown, reference solution + bug analysis, AI-assistant usage stats, and an
  evaluator system prompt for ChatGPT — **download it as a file or copy it to your clipboard**
  with one click (the copy button works on Windows and Linux, in any mainstream browser).
- **Question history** — a filterable archive of every generated challenge (search by title or
  topic, filter by difficulty and status) alongside the score you earned on each.
- **Performance analytics** — a deep-dive dashboard aggregated server-side from your history:
  completion rate, average/best score and day streak, a score-over-time trend, per-difficulty and
  per-topic breakdowns, average points per scoring component, the hidden-test categories you miss
  most, and hint / blocked-assistant usage. Charts are hand-rolled SVG & CSS (no chart library).

## Run it

Requirements: **Node.js ≥ 22.13** (uses built-in `node:sqlite`), **g++** (C++17), and a
sandbox backend (Docker or bubblewrap; see above).

```bash
npm install
npm run build      # build the SPA into web/dist
npm start          # API + app on http://localhost:5177
```

Dev mode (hot reload): `npm run dev` → app on :5173, API proxied from :5177.

If your system `node` is older than 22.13, prepend a newer one:

```bash
export PATH="$HOME/.local/share/pi-node/node-v22.23.2-linux-x64/bin:$PATH"
```

## Configure your LLM server

Open **Settings** in the app:

1. Pick the dialect — **OpenAI-compatible** (Ollama, LM Studio, vLLM, …) or
   **Anthropic-compatible** — and enter **host + port** (or a full base URL).
2. Click **Detect models** — models from your server appear in a dropdown; pick one
   (or type a custom model ID).
3. **Test connection** to verify.

For reasoning models, set **Reasoning effort** to `none` (or leave the default large token
budget) — reasoning models can otherwise burn the whole token budget and return no answer.
Keys never leave the server. See `.env.example` for env-var seeding.

## Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | dev servers (API :5177 + Vite :5173) |
| `npm run build` | build the SPA |
| `npm start` | production server (API + SPA, :5177) |
| `npm test` | unit + integration tests (integration needs a sandbox) |
| `npm run test:e2e` | Playwright end-to-end (expects `web/dist`) |
| `npm run typecheck` | `tsc --noEmit` (server + web) |

Scores are platform metrics, not predictions of any official exam result; subjective
quality is left to the report's ChatGPT evaluator.

## License

MIT © 2026 [Ishandeep48](https://github.com/Ishandeep48) — see [LICENSE](LICENSE).