# UI Workflow — Need Summary (00)

## Product
Debugging Assessment Platform — a local-first web tool that generates C++17 debugging
challenges, hosts a timed editing session (Monaco), runs visible tests on demand, keeps
hidden tests sealed until submission, scores the candidate objectively, and exports a
ChatGPT-ready Markdown report.

## Who uses it
One user: the candidate/learner preparing for technical assessments, on their own machine.
Single session at a time; no accounts, no collaboration.

## The one thing they came to do
On the assessment screen: **find and fix the bug, verified by tests, against the clock.**
Everything else (history, settings, reports) serves that loop.

## Core tasks
1. Configure the LLM endpoint once (Settings).
2. Start a new assessment (choose difficulty/topic/counts/duration).
3. Read the problem, edit code, run visible tests, iterate (the timed loop).
4. Submit once (or within max attempts), see aggregate hidden results + score.
5. Download the Markdown report; revisit past assessments from history.

## Constraints that shape the UI
- Timed work: chrome must be calm, fast, zero decorative motion during the loop.
- Trust: hidden-test integrity is the product's promise — the UI must visibly communicate
  what is sealed (no fake "hidden tests ready" theater; show counts only).
- Honesty: sandbox tier, score formula, and score band must be inspectable, not decorative.
- Local-first: no external fonts/CDNs; system type stack; offline after install.