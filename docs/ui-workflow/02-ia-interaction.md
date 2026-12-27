# UI Workflow — IA & Interaction (02)

## Routes / IA
| Route | Page | Purpose |
| --- | --- | --- |
| `/` | Dashboard | resume card (if active), history table, New Assessment CTA |
| `/new` | New Assessment | configuration form → starts generation |
| `/assessment/:id` | Workbench | READY → start; GENERATING → progress; IN_PROGRESS → timed loop; EVALUATED → revise banner |
| `/results/:id` | Results | score breakdown, hidden aggregates, failure categories, report download, finish |
| `/settings` | Settings | LLM config + connection test, sandbox status, hint policy |

Navigation: top bar (Dashboard / Settings) + in-page actions. No sidebar — the workbench
needs the width.

## Key flows (task → action → visible result → failure behavior)
1. **New assessment**: fill form → "Generate question" → workbench shows GENERATING with
   spinner + note "asking your LLM…". Failure → error card with message + "Retry" (calls
   retry-generation) — never a silent dead end.
2. **Timed loop**: edit (autosave 1s debounce; dirty dot in editor header) → "Run visible
   tests" → results panel shows compile status first, then per-test chips + details.
   Compile failure shows the compiler output verbatim. Runtime/memory shown when measured,
   "n/a" when not (never faked).
3. **Submit**: confirm dialog (attempt n of max, time remaining, "this freezes your code")
   → workbench locks → results page. Timeout: server auto-submits; workbench polls and
   redirects to results with a "time expired — auto-submitted" note.
4. **Revise & resubmit** (only if attempts remain and deadline not passed): results page
   "Revise" → workbench unlocked with banner; editing a new snapshot; next submit freezes
   a new snapshot (old ones kept in history/report).
5. **Hints** (only when enabled): "Request hint (n/3)" progressive disclosure; every
   request logged; score impact stated on the button tooltip.
6. **Report**: results + history "Download report" → same markdown file; filename from the
   server.
7. **Settings**: edit fields → "Save"; "Test connection" pings the configured endpoint and
   shows latency or the exact error (unreachable vs HTTP vs timeout). Sandbox card shows
   active tier + per-backend probe detail + "Re-check" button; weak tier shows a persistent
   warning everywhere code runs.

## States
- Empty history: "No assessments yet — run your first one." + CTA.
- Loading: skeletons only where data is fetched async; spinners for server work.
- Error: inline card with the server's message + what to do next (e.g. "check host/port",
  "sandbox unavailable: <instructions>"). Unknown is not failed: generation in flight shows
  progress, never "failed".
- Sealed tests: hidden count is shown as a number with a lock glyph; no fake per-test UI.

## Accessibility
- All icon buttons have aria-label; focus-visible rings (2px accent, 2px offset).
- Results panel is `aria-live="polite"` for pass/fail updates; timer not announced.
- Tables use real `<table>` markup; forms use labelled inputs; contrast ≥ 4.5:1 both themes.
- Keyboard: editor is Monaco (full shortcuts); page actions reachable by Tab; confirm
  dialog traps focus and closes on Esc/backdrop-click (not on drag from inside).

## Responsive
- ≥1100px: three-pane workbench. 800–1100: results panel moves below editor. <800:
  problem panel collapses into a drawer/accordion above the editor; no sideways scroll.
- Screenshots audited at 1280 and 375 in both themes.