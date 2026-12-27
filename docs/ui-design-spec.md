# UI Design Spec — Debugging Assessment Platform

Consolidated from `docs/ui-workflow/00-need-summary.md`, `01-visual-direction.md`,
`02-ia-interaction.md`. Skills applied: frontend-design, apple-hig/apple-design,
apple-motion (see 01 for per-skill rationale). External routing: no third-party skill
install was needed; built-in protocol + local skills covered every stage.

## 1. Positioning & users
Local-first precision instrument for one learner preparing for technical debugging
assessments. The UI's job: make the timed debug loop (read → edit → test → fix) fast and
calm, and make the integrity promises (sealed hidden tests, honest score, honest sandbox)
visible and inspectable.

## 2. Visual tokens (implementation source of truth)
Defined in `web/styles/tokens.css` as CSS custom properties with `[data-theme]` switching:

- Ground/surface/ink/line and accent/success/warn/danger values exactly as tabulated in
  `01-visual-direction.md`. Accent `#35688f` (light) / `#7fa9cd` (dark) is the ONLY accent,
  reserved for the primary action, focus rings, and links.
- Type scale 11.5/13/14/16/20/28; system sans for UI, `ui-monospace` stack for code;
  headings weight 650–700, tracking −0.01em. No all-caps micro-labels over headings.
- Radii: 6px controls, 10px cards. Spacing on a 4px grid (4/8/12/16/24/32).
- Hairline borders `1px solid var(--line)`; elevation via subtle shadow only on overlays.

## 3. Components
- **Test strip / chips**: signature motif. 10×10px rounded blocks; ok/danger fill; used in
  the results pane header and per-test rows. Chip color transition 160ms (`--motion-med`).
  On the Results page hidden tests are shown as an aggregate proportion bar only —
  per-test hidden detail is never fabricated or disclosed.
- **Buttons**: primary (accent fill), secondary (surface + line), ghost, danger. Press
  feedback `scale(0.97)` @100ms on `:active`; disabled state with reduced opacity +
  `cursor: not-allowed`; every control either works or explains why it cannot.
- **Segmented control** for difficulty (3 options, sliding-free instant state change).
- **Selects**: fully styled (trigger + menu + option hover/selected/focus) in both themes —
  no browser-default dropdowns.
- **Toggles**: switches for boolean config; state color = accent when on.
- **Cards**: surface + hairline + 10px radius; section headers 16px/650.
- **Confirm dialog**: overlay 160ms fade + panel 180ms rise; Esc + backdrop click close;
  focus trap (Tab cycles within the dialog) + focus restored to the trigger on close;
  danger/primary action buttons; shows consequence text ("freezes your code").
- **Banner** (warn/danger/info): for insecure sandbox, timeouts, generation errors.
- **Sandbox chip** in top bar: tier name + dot (strong/moderate=accent, weak=warn).

## 4. Page layouts
- **Shell**: 48px top bar; content max-width 1200px (workbench full-width).
- **Dashboard**: title row + primary CTA; resume card when an assessment is active;
  history `<table>` (date, title, topic, difficulty, status pill, score, time, actions).
- **New Assessment**: single-column form, grouped: Difficulty/topic → Tests & timing →
  Assistance (hints, AI, reveal) with helper text; sticky footer with Generate button.
- **Workbench**: grid `300px 1fr 340px` (≥1100px); editor header carries dirty dot,
  reset, save-state; problem pane scrolls independently; results pane: compile status →
  test strip → per-test details (input/expected/actual) → runtime/memory → errors.
- **Results**: score numeral 28px + band; component table with basis text; hidden summary
  + failure categories; report download (primary); revise/finish actions.
- **Settings**: two columns (LLM | sandbox+policy) collapsing to one; connection-test
  result inline; API key field shows "set/not set" placeholder, never the value.

## 5. Motion
Per `01-visual-direction.md` §Motion: press-on-pointer-down feedback, 100–180ms functional
transitions, no looping/decorative motion, tabular-nums timer, full
`prefers-reduced-motion` kill switch.

## 6. States & honesty rules
- Empty/loading/error states per `02-ia-interaction.md` §States.
- Numbers shown only when measured (runtime/memory "n/a" otherwise).
- Hidden tests: count + lock only; aggregate after submission; never inputs/outputs
  (unless the educational reveal was enabled before submission — then the report says so).
- Sandbox tier and score formula always inspectable (Settings; report §10).

## 7. Accessibility & responsive
Per `02-ia-interaction.md` §Accessibility/§Responsive. Audit at 1280 & 375, both themes,
with long text; reduced-motion verified; keyboard-only pass on the main loop.