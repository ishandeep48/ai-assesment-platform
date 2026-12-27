import { describe, it, expect } from 'vitest';
import {
  parseGuardVerdict,
  buildAssistantContext,
  ASSISTANT_SYSTEM_PROMPT,
  REFUSAL_TEXT,
  type AssistantQuestionContext,
} from '../../server/assistant.js';

const q: AssistantQuestionContext = {
  title: 'Test Question',
  topic: 'Hash maps',
  difficulty: 'Medium',
  statement: 'COUNT THE POSITIVE NUMBERS.',
  inputFormat: 'n then n ints',
  outputFormat: 'one integer',
  constraints: '0 <= n <= 100',
  expectedBehaviour: 'count positives',
  examples: [{ input: '3\n1 -2 3', expectedOutput: '2' }],
};

describe('parseGuardVerdict (fail-closed)', () => {
  it('passes only a clear PASS', () => {
    expect(parseGuardVerdict('PASS')).toBe('PASS');
    expect(parseGuardVerdict('pass')).toBe('PASS');
    expect(parseGuardVerdict('  PASS. The reply only shows syntax.')).toBe('PASS');
  });

  it('blocks anything else, including garbage and empty output', () => {
    expect(parseGuardVerdict('BLOCK')).toBe('BLOCK');
    expect(parseGuardVerdict('block')).toBe('BLOCK');
    expect(parseGuardVerdict('')).toBe('BLOCK');
    expect(parseGuardVerdict('The bug is on line 5')).toBe('BLOCK');
    expect(parseGuardVerdict('I cannot decide')).toBe('BLOCK');
  });

  it('accepts JSON-forced verdict envelopes as PASS only when they say PASS', () => {
    expect(parseGuardVerdict('{"verdict": "PASS"}')).toBe('PASS');
    expect(parseGuardVerdict('{"answer": "pass"}')).toBe('PASS');
    expect(parseGuardVerdict('{"verdict": "BLOCK"}')).toBe('BLOCK');
    expect(parseGuardVerdict('{"reasoning": "PASS is right here"}')).toBe('BLOCK');
    expect(parseGuardVerdict('{not json')).toBe('BLOCK');
  });
});

describe('buildAssistantContext', () => {
  it('puts the policy system prompt first and includes question, code and message', () => {
    const msgs = buildAssistantContext(q, [], 'int main() { return 0; }', 'how do I sort?');
    expect(msgs[0].role).toBe('system');
    expect(msgs[0].content).toBe(ASSISTANT_SYSTEM_PROMPT);
    const all = msgs.map((m) => m.content).join('\n');
    expect(all).toContain('COUNT THE POSITIVE NUMBERS.');
    expect(all).toContain('int main() { return 0; }');
    expect(all).toContain('how do I sort?');
    expect(all).toContain('Example 1');
  });

  it('includes chat history in order and caps it at the last 20 messages', () => {
    const history = Array.from({ length: 30 }, (_, i) => ({
      role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `msg${i}`,
    }));
    const msgs = buildAssistantContext(q, history, 'code', 'question');
    const contents = msgs.map((m) => m.content);
    expect(contents).toContain('msg10'); // index 10 = first of the last 20
    expect(contents).not.toContain('msg9');
    expect(contents).toContain('msg29');
  });

  it('builds the context only from the safe fields it is given', () => {
    // The AssistantQuestionContext type structurally has no secret fields;
    // the integration test verifies the DB mapping never reads secrets.
    const msgs = buildAssistantContext(q, [], 'x', 'y');
    const all = msgs.map((m) => m.content).join('\n');
    expect(all).toContain('x');
    expect(all).toContain('y');
    expect(all).not.toContain('reference_solution');
    expect(all).not.toContain('bug_explanations');
  });
});

describe('policy prompt', () => {
  it('encodes the never-reveal rules and the syntax allowance', () => {
    expect(ASSISTANT_SYSTEM_PROMPT).toContain('NEVER identify');
    expect(ASSISTANT_SYSTEM_PROMPT).toContain(
      'NEVER state, describe, imply, or confirm the correct logic',
    );
    expect(ASSISTANT_SYSTEM_PROMPT).toContain('SYNTAX');
    expect(ASSISTANT_SYSTEM_PROMPT).toContain(REFUSAL_TEXT);
    expect(REFUSAL_TEXT).toContain("can't tell you what's wrong");
  });
});