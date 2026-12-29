import { describe, it, expect } from 'vitest';
import { computeScore, scoreBand, type ScoringInput } from '../../shared/scoring.js';

const base: ScoringInput = {
  hiddenTotal: 6,
  hiddenPassed: 6,
  visibleTotal: 2,
  visiblePassed: 2,
  edgeTotal: 5,
  edgePassed: 5,
  compileRuns: 3,
  compileFailures: 0,
  submittedMedianMs: 10,
  referenceMedianMs: 8,
  timeUsedS: 300,
  durationS: 1200,
  hintsUsed: 0,
  hintPenaltyEach: 5,
};

function scoreWith(patch: Partial<ScoringInput>) {
  return computeScore({ ...base, ...patch });
}

describe('computeScore', () => {
  it('awards a full 100 for a perfect run', () => {
    const s = scoreWith({});
    expect(s.total).toBe(100);
    expect(s.band).toBe('Strong');
    expect(s.components).toHaveLength(7);
  });

  it('scales functional correctness by hidden pass rate', () => {
    const s = scoreWith({ hiddenPassed: 3, edgePassed: 2 });
    const correctness = s.components.find((c) => c.name === 'Functional correctness');
    expect(correctness?.points).toBe(20); // 3/6 * 40
  });

  it('enumerates the counted edge categories so the basis reconciles with the appendix', () => {
    const s = scoreWith({ edgeCategoryBreakdown: 'boundary×1, empty×1, large×1, negative×1' });
    const edge = s.components.find((c) => c.name === 'Edge-case handling');
    expect(edge?.detail).toContain('5/5 edge-category hidden tests passed');
    expect(edge?.detail).toContain('boundary×1, empty×1, large×1, negative×1');
    expect(edge?.detail).toContain('see the appendix');
  });

  it('penalizes compile failures', () => {
    const s = scoreWith({ compileRuns: 4, compileFailures: 2 });
    const comp = s.components.find((c) => c.name === 'Compile reliability');
    expect(comp?.points).toBe(5); // 10 * (1 - 2/4)
  });

  it('floors compile reliability at zero', () => {
    const s = scoreWith({ compileRuns: 2, compileFailures: 5 });
    const comp = s.components.find((c) => c.name === 'Compile reliability');
    expect(comp?.points).toBe(0);
  });

  it('applies hint penalty and clamps the total at zero', () => {
    const s = scoreWith({
      hiddenPassed: 0,
      edgePassed: 0,
      visiblePassed: 0,
      compileRuns: 5,
      compileFailures: 5,
      submittedMedianMs: 1000,
      referenceMedianMs: 10,
      timeUsedS: 1200,
      hintsUsed: 3,
      hintPenaltyEach: 5,
    });
    const hint = s.components.find((c) => c.name === 'Hint penalty');
    expect(hint?.points).toBe(-15);
    expect(s.total).toBe(0); // clamped, never negative
  });

  it('degrades time management linearly after 75%', () => {
    expect(scoreWith({ timeUsedS: 900 }).components.find((c) => c.name === 'Time management')?.points).toBe(10); // 75% of 1200
    expect(scoreWith({ timeUsedS: 1200 }).components.find((c) => c.name === 'Time management')?.points).toBe(0);
    const mid = scoreWith({ timeUsedS: 1050 }).components.find((c) => c.name === 'Time management');
    expect(mid?.points).toBe(5); // halfway between 75% and 100%
  });

  it('gives neutral efficiency when runtimes are not measurable', () => {
    const s = scoreWith({ submittedMedianMs: null });
    expect(s.components.find((c) => c.name === 'Efficiency')?.points).toBe(5);
  });

  it('scales edge component by hidden rate when no edge tests exist', () => {
    const s = scoreWith({ edgeTotal: 0, hiddenPassed: 3, edgePassed: 0 });
    const edge = s.components.find((c) => c.name === 'Edge-case handling');
    expect(edge?.points).toBe(7.5); // 3/6 * 15
  });
});

describe('scoreBand', () => {
  it('maps totals to bands', () => {
    expect(scoreBand(95)).toBe('Strong');
    expect(scoreBand(80)).toBe('Solid');
    expect(scoreBand(65)).toBe('Developing');
    expect(scoreBand(45)).toBe('Needs work');
    expect(scoreBand(10)).toBe('Not yet');
  });
});