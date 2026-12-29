import type { ScoreComponent, ScoreResult } from './types.js';

export interface ScoringInput {
  hiddenTotal: number;
  hiddenPassed: number;
  visibleTotal: number;
  visiblePassed: number;
  /** Edge-category hidden tests (boundary/empty/duplicates/large/negative). */
  edgeTotal: number;
  edgePassed: number;
  /**
   * Per-category counts of the edge tests (e.g. "boundary×1, large×1"), so the
   * report's edge basis can be reconciled row-by-row against the appendix
   * instead of contradicting it.
   */
  edgeCategoryBreakdown?: string;
  compileRuns: number;
  compileFailures: number;
  /** Median runtime of the submitted solution (ms); null when not measurable. */
  submittedMedianMs: number | null;
  referenceMedianMs: number | null;
  timeUsedS: number;
  durationS: number;
  hintsUsed: number;
  /** Points deducted per hint revealed (default 5). */
  hintPenaltyEach: number;
}

export function scoreBand(total: number): string {
  if (total >= 90) return 'Strong';
  if (total >= 75) return 'Solid';
  if (total >= 60) return 'Developing';
  if (total >= 40) return 'Needs work';
  return 'Not yet';
}

const r1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Transparent 100-point objective formula (documented verbatim in reports):
 *  - Functional correctness 40: hidden pass rate x 40
 *  - Visible tests          15: final visible pass rate x 15
 *  - Edge-case handling     15: edge-hidden pass rate x 15 (if no edge tests were
 *                               generated, scaled by hidden pass rate instead)
 *  - Compile reliability    10: 10 x max(0, 1 - compileFailures / max(1, runs))
 *  - Efficiency             10: 10 if median runtime <= 2x reference median;
 *                               5 if measurable but slower, or not measurable
 *  - Time management        10: 10 if time used <= 75% of duration, linearly
 *                               down to 0 at 100%
 *  - Hints                  penalty: -hintPenaltyEach per hint revealed
 * Total clamped to [0, 100]. Subjective code quality is intentionally NOT part
 * of this objective score (the report's ChatGPT evaluator covers it).
 */
export function computeScore(input: ScoringInput): ScoreResult {
  const components: ScoreComponent[] = [];

  const correctness = input.hiddenTotal > 0 ? (input.hiddenPassed / input.hiddenTotal) * 40 : 0;
  components.push({
    name: 'Functional correctness',
    points: r1(correctness),
    max: 40,
    detail: `${input.hiddenPassed}/${input.hiddenTotal} hidden tests passed x 40`,
  });

  const visible = input.visibleTotal > 0 ? (input.visiblePassed / input.visibleTotal) * 15 : 0;
  components.push({
    name: 'Visible tests',
    points: r1(visible),
    max: 15,
    detail: `${input.visiblePassed}/${input.visibleTotal} visible tests passed at final state x 15`,
  });

  let edge: number;
  let edgeDetail: string;
  if (input.edgeTotal > 0) {
    edge = (input.edgePassed / input.edgeTotal) * 15;
    edgeDetail = `${input.edgePassed}/${input.edgeTotal} edge-category hidden tests passed${
      input.edgeCategoryBreakdown
        ? ` (categories counted: ${input.edgeCategoryBreakdown}; see the appendix)`
        : ''
    } x 15`;
  } else {
    edge = input.hiddenTotal > 0 ? (input.hiddenPassed / input.hiddenTotal) * 15 : 0;
    edgeDetail = `No edge-category hidden tests generated; scaled by hidden pass rate (${input.hiddenPassed}/${input.hiddenTotal}) x 15`;
  }
  components.push({ name: 'Edge-case handling', points: r1(edge), max: 15, detail: edgeDetail });

  const compile =
    10 * Math.max(0, 1 - input.compileFailures / Math.max(1, input.compileRuns));
  components.push({
    name: 'Compile reliability',
    points: r1(compile),
    max: 10,
    detail: `10 x max(0, 1 - ${input.compileFailures} compile failures / max(1, ${input.compileRuns} runs))`,
  });

  let efficiency: number;
  let effDetail: string;
  if (input.submittedMedianMs != null && input.referenceMedianMs != null) {
    if (input.submittedMedianMs <= 2 * input.referenceMedianMs) {
      efficiency = 10;
      effDetail = `Median runtime ${input.submittedMedianMs}ms <= 2x reference ${input.referenceMedianMs}ms`;
    } else {
      efficiency = 5;
      effDetail = `Median runtime ${input.submittedMedianMs}ms > 2x reference ${input.referenceMedianMs}ms`;
    }
  } else {
    efficiency = 5;
    effDetail = 'Runtime not measurable on this sandbox; neutral 5 awarded';
  }
  components.push({ name: 'Efficiency', points: efficiency, max: 10, detail: effDetail });

  let time: number;
  if (input.durationS <= 0) {
    time = 0;
  } else if (input.timeUsedS <= 0.75 * input.durationS) {
    time = 10;
  } else {
    time = 10 * Math.max(0, 1 - (input.timeUsedS / input.durationS - 0.75) / 0.25);
  }
  components.push({
    name: 'Time management',
    points: r1(time),
    max: 10,
    detail: `Time used ${Math.round(input.timeUsedS)}s of ${Math.round(input.durationS)}s; 10 at <=75%, linear to 0 at 100%`,
  });

  const hintPenalty = input.hintsUsed * input.hintPenaltyEach;
  components.push({
    name: 'Hint penalty',
    points: -r1(hintPenalty),
    max: 0,
    detail: `${input.hintsUsed} hints x -${input.hintPenaltyEach} points each`,
  });

  const raw = components.reduce((s, c) => s + c.points, 0);
  const total = r1(Math.min(100, Math.max(0, raw)));
  return { components, total, band: scoreBand(total) };
}

export const SCORING_FORMULA_TEXT = `Objective score (max 100, clamped to [0,100]):
- Functional correctness: hidden pass rate x 40
- Visible tests: final visible pass rate x 15
- Edge-case handling: edge-category hidden pass rate x 15 (scaled by hidden pass rate if no edge tests were generated)
- Compile reliability: 10 x max(0, 1 - compileFailures / max(1, runs))
- Efficiency: 10 if median runtime <= 2x reference median, else 5 (neutral when not measurable)
- Time management: 10 if time used <= 75% of duration, linearly down to 0 at 100%
- Hint penalty: -5 points per hint revealed (configurable)
Subjective code quality is evaluated separately by the ChatGPT evaluator and is NOT part of this score.`;