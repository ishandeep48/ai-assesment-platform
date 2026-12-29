import { describe, it, expect } from 'vitest';
import {
  expandTestGenerator,
  inlineTestBudgetIssue,
  materializeRawTestCase,
  MAX_INLINE_TEST_CHARS,
  MAX_MATERIALIZED_TEST_CHARS,
} from '../../shared/generators.js';
import { generatedTestCaseSchema } from '../../shared/schemas.js';

describe('expandTestGenerator (deterministic large-test expansion)', () => {
  it('repeat: line × count wrapped in prefix/suffix', () => {
    expect(expandTestGenerator({ gen: 'repeat', line: '1\n', count: 3, prefix: 'n\n' })).toBe('n\n1\n1\n1\n');
    expect(expandTestGenerator({ gen: 'repeat', line: 'a', count: 2, suffix: '\n' })).toBe('aa\n');
  });

  it('seq: inclusive integer range joined by the separator', () => {
    expect(expandTestGenerator({ gen: 'seq', from: 1, to: 3 })).toBe('1 2 3');
    expect(expandTestGenerator({ gen: 'seq', from: 1, to: 3, sep: '\n', prefix: '3\n' })).toBe('3\n1\n2\n3');
  });

  it('random: seeded and deterministic, values within [min, max]', () => {
    const a = expandTestGenerator({ gen: 'random', seed: 7, count: 50, min: -5, max: 5 });
    const b = expandTestGenerator({ gen: 'random', seed: 7, count: 50, min: -5, max: 5 });
    const c = expandTestGenerator({ gen: 'random', seed: 8, count: 50, min: -5, max: 5 });
    expect(a).toBe(b); // same spec in, same bytes out — the oracle depends on it
    expect(a).not.toBe(c);
    const parts = a.split(' ');
    expect(parts).toHaveLength(50);
    for (const v of parts.map(Number)) {
      expect(v).toBeGreaterThanOrEqual(-5);
      expect(v).toBeLessThanOrEqual(5);
    }
  });

  it('throws when the expansion exceeds the materialisation budget or count range', () => {
    expect(() =>
      expandTestGenerator({ gen: 'repeat', line: 'abc', count: MAX_MATERIALIZED_TEST_CHARS / 3 + 1 }),
    ).toThrow(/materialisation budget/);
    expect(() => expandTestGenerator({ gen: 'repeat', line: 'ab', count: 1_000_001 })).toThrow(
      /out of range/,
    );
    expect(() => expandTestGenerator({ gen: 'random', seed: 1, count: 5, min: 5, max: 1 })).toThrow(
      /max < min/,
    );
  });
});

describe('inlineTestBudgetIssue (size budget before any sandbox/LLM retry)', () => {
  it('passes small literals and generator-backed cases', () => {
    expect(inlineTestBudgetIssue('5\n1 2 3\n')).toBeNull();
    expect(inlineTestBudgetIssue(undefined)).toBeNull(); // generator: checked at expansion
  });

  it('rejects oversized literals with an explicit generator instruction', () => {
    const issue = inlineTestBudgetIssue('x'.repeat(MAX_INLINE_TEST_CHARS + 1));
    expect(issue).toContain('generator');
    expect(issue).toContain(String(MAX_INLINE_TEST_CHARS));
  });
});

describe('generatedTestCaseSchema (literal XOR generator)', () => {
  it('accepts legacy literal-only and generator-only cases; rejects both or neither', () => {
    expect(() => generatedTestCaseSchema.parse({ input: 'a\n', expected_output: '1' })).not.toThrow();
    expect(() =>
      generatedTestCaseSchema.parse({ generator: { gen: 'repeat', line: 'a\n', count: 2 }, expected_output: '1' }),
    ).not.toThrow();
    expect(() =>
      generatedTestCaseSchema.parse({
        input: 'a\n',
        generator: { gen: 'seq', from: 1, to: 2 },
        expected_output: '1',
      }),
    ).toThrow();
    expect(() => generatedTestCaseSchema.parse({ expected_output: '1' })).toThrow();
  });
});

describe('materializeRawTestCase (backward compatibility)', () => {
  it('passes legacy literals through untouched and expands generators', () => {
    expect(materializeRawTestCase({ input: 'a\n', expected_output: '1' })).toEqual({
      input: 'a\n',
      expected_output: '1',
    });
    expect(
      materializeRawTestCase({ generator: { gen: 'repeat', line: 'a\n', count: 2 }, expected_output: '1' }),
    ).toEqual({ input: 'a\na\n', expected_output: '1' });
  });
});