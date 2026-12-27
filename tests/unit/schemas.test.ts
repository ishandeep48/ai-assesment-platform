import { describe, it, expect } from 'vitest';
import { parseConfig, parseLlmSettings, generatedQuestionSchema } from '../../shared/schemas.js';
import { DEFAULT_CONFIG } from '../../shared/types.js';
import { canTransition } from '../../server/states.js';

describe('assessment config', () => {
  it('applies spec defaults', () => {
    const c = parseConfig({});
    expect(c.difficulty).toBe('Medium');
    expect(c.language).toBe('cpp17');
    expect(c.topic).toBe('mixed');
    expect(c.visibleCount).toBe(3);
    expect(c.hiddenCount).toBe(7);
    expect(c.durationMin).toBe(20);
    expect(c.hintsEnabled).toBe(false);
    expect(c.aiAssistanceEnabled).toBe(false);
    expect(c.revealHiddenAfter).toBe(false);
  });

  it('rejects out-of-range values', () => {
    expect(() => parseConfig({ durationMin: 1 })).toThrow();
    expect(() => parseConfig({ hiddenCount: 2 })).toThrow();
    expect(() => parseConfig({ visibleCount: 99 })).toThrow();
    expect(() => parseConfig({ language: 'python' })).toThrow();
  });

  it('accepts a valid override', () => {
    const c = parseConfig({ difficulty: 'Hard', hiddenCount: 10, durationMin: 45 });
    expect(c.difficulty).toBe('Hard');
    expect(c.hiddenCount).toBe(10);
  });

  it('defaults match DEFAULT_CONFIG', () => {
    expect(parseConfig({})).toMatchObject(DEFAULT_CONFIG);
  });
});

describe('llm settings', () => {
  it('merges with defaults and validates bounds', () => {
    const s = parseLlmSettings({ provider: 'openai', host: '1.2.3.4', port: '11434' });
    expect(s.provider).toBe('openai');
    expect(s.timeoutMs).toBe(120000);
    expect(() => parseLlmSettings({ timeoutMs: 10 })).toThrow();
    expect(() => parseLlmSettings({ temperature: 5 })).toThrow();
  });
});

describe('generated question schema', () => {
  const valid = {
    title: 'Test question',
    problem_statement: 'A sufficiently long problem statement here.',
    input_format: 'one integer',
    output_format: 'one integer',
    constraints: 'n <= 100',
    expected_behaviour: 'returns the answer',
    buggy_starter_code: 'int main() { return 0; }',
    intended_approach: 'direct computation',
    reference_solution: 'int main() { return 0; }',
    visible_test_cases: [{ input: '1\n', expected_output: '1' }],
    hidden_test_cases: [{ input: '2\n', expected_output: '2', category: 'boundary' }],
    bug_explanations: [{ description: 'wrong operator', fix: 'use >=' }],
    difficulty: 'Easy',
    topic: 'Arrays',
    expected_time_complexity: 'O(n)',
    expected_space_complexity: 'O(1)',
  };

  it('accepts a complete question', () => {
    const r = generatedQuestionSchema.parse(valid);
    expect(r.visible_test_cases[0].category).toBe('normal'); // default applied
    expect(r.hidden_test_cases[0].category).toBe('boundary');
  });

  it('rejects missing fields and bad enums', () => {
    const { title, ...noTitle } = valid;
    expect(() => generatedQuestionSchema.parse(noTitle)).toThrow();
    expect(() => generatedQuestionSchema.parse({ ...valid, difficulty: 'Impossible' })).toThrow();
    expect(() => generatedQuestionSchema.parse({ ...valid, visible_test_cases: [] })).toThrow();
    expect(() =>
      generatedQuestionSchema.parse({ ...valid, hidden_test_cases: [{ input: 'x', expected_output: 'y', category: 'nope' }] }),
    ).toThrow();
  });
});

describe('state machine', () => {
  it('allows the happy path', () => {
    const path = [
      'IDLE',
      'GENERATING_QUESTION',
      'READY',
      'IN_PROGRESS',
      'SUBMITTED',
      'RUNNING_HIDDEN_TESTS',
      'EVALUATED',
      'REPORT_GENERATED',
    ] as const;
    for (let i = 0; i < path.length - 1; i++) {
      expect(canTransition(path[i], path[i + 1])).toBe(true);
    }
  });

  it('forbids hidden evaluation before submission', () => {
    expect(canTransition('IN_PROGRESS', 'RUNNING_HIDDEN_TESTS')).toBe(false);
    expect(canTransition('READY', 'SUBMITTED')).toBe(false);
    expect(canTransition('IDLE', 'EVALUATED')).toBe(false);
  });

  it('allows revise-and-resubmit only from EVALUATED', () => {
    expect(canTransition('EVALUATED', 'IN_PROGRESS')).toBe(true);
    expect(canTransition('IN_PROGRESS', 'EVALUATED')).toBe(false);
  });

  it('makes REPORT_GENERATED terminal', () => {
    expect(canTransition('REPORT_GENERATED', 'IN_PROGRESS')).toBe(false);
    expect(canTransition('REPORT_GENERATED', 'IDLE')).toBe(false);
  });
});