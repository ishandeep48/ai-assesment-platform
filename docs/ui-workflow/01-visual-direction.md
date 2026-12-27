# UI Workflow — Visual Direction (01)

Skills applied: `frontend-design` (anti-generic direction, control honesty),
`apple-hig` / `apple-design` (clarity, grouping, contrast, light+dark),
`apple-motion` (press feedback, ≤200ms functional motion, interruptible, reduced-motion).

## Message
A precision instrument for developers, not a landing page. The first screen is the current
task or the history; no slogan, no hero.

## Color (named values, one job each)
Light theme ground is cool paper-gray, dark theme is graphite — deliberately NOT the
forbidden "near-black + acid accent" look: the accent is a desaturated **blued steel**,
and semantic colors are muted, never neon.

| Token | Light | Dark | Job |
| --- | --- | --- | --- |
| `--ground` | `#f4f5f7` | `#15171c` | app background |
| `--surface` | `#ffffff` | `#1d2026` | cards, panels |
| `--surface-2` | `#eceef1` | `#23262d` | insets, table stripes |
| `--ink` | `#1b1e24` | `#e8eaee` | primary text |
| `--ink-2` | `#5b6270` | `#9aa1ad` | secondary text |
| `--line` | `#d8dbe1` | `#2e323a` | hairlines/borders |
| `--accent` | `#35688f` | `#7fa9cd` | ONE accent: primary action, focus, links |
| `--accent-ink` | `#ffffff` | `#10131a` | text on accent |
| `--ok` | `#2e7d5b` | `#6fbf9a` | passing tests, success |
| `--warn` | `#a06d1d` | `#d9a441` | warnings, insecure-sandbox banner |
| `--danger` | `#b0443a` | `#e08177` | failing tests, destructive |

Error/warning/success are separate from the accent, per frontend-design rules.

## Type
- Body/UI: system stack (`-apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif`)
  — offline-safe, HIG-native. Display = same family, weight 650–700, tracking −0.01em.
- Code/mono: `ui-monospace, "SF Mono", "Cascadia Code", "JetBrains Mono", Menlo, Consolas, monospace`.
- Scale: 11.5 (labels) / 13 (UI dense) / 14 (body) / 16 / 20 (page title) / 28 (score numeral).
  No tiny all-caps labels over headings; no gradient headlines.

## Layout
- App shell: slim 48px top bar (name, nav, sandbox-tier chip, theme toggle) + content column.
- Assessment screen: three-pane workbench — problem (left, 300px), editor (center, flex),
  results (right/bottom, 340px). Quiet surfaces; the data is in front.
- Forms: single column, grouped sections with hairline separators; native-feeling controls.

## Signature
The **test strip**: a thin row of test chips (small rounded blocks, ok/danger fill) that
reads like a build-status bar — the product's own artifact (tests) as the visual motif.
It appears on the workbench results panel and in the history table. Everything else stays
calmer than the strip.

## Motion (apple-motion)
- Feedback on press, not release: `button:active { transform: scale(0.97) }`, 100ms ease-out.
- Functional transitions only: view enter 180ms fade/rise, chip state 160ms color,
  panel reveal 160ms. Nothing loops, nothing parallaxes, nothing during timed work
  except immediate feedback.
- `prefers-reduced-motion: reduce` → all animation/transition durations 0ms.
- Timer is plain tabular-nums text — no ticking animation.

## Anti-generic check (would it still fit if renamed?)
No: the test-strip motif, sealed-test honesty chips, and diff-hunk work history are
drawn from debugging/test culture specifically.