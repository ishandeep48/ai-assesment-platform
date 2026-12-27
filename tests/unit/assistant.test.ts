import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock only the two modules realGuard talks to, keeping every other export of
// those modules intact (importOriginal) so the rest of the import graph still
// loads. getLlmSettings / callOpenAI / callAnthropic become vi.fn() spies we
// control per test — no DB, no network.
vi.mock('../../server/settings.js', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, getLlmSettings: vi.fn() };
});
vi.mock('../../server/llm/providers.js', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, callOpenAI: vi.fn(), callAnthropic: vi.fn() };
});

import {
  parseGuardVerdict,
  buildAssistantContext,
  formatProblemContext,
  realGuard,
  resolveAssistantReply,
  ASSISTANT_SYSTEM_PROMPT,
  GUARD_SYSTEM_PROMPT,
  REFUSAL_TEXT,
  EMPTY_RESPONSE_TEXT,
  type AssistantQuestionContext,
} from '../../server/assistant.js';
import { getLlmSettings } from '../../server/settings.js';
import { callOpenAI, callAnthropic } from '../../server/llm/providers.js';
import type { LlmSettings } from '../../shared/types.js';

function llm(provider: LlmSettings['provider']): LlmSettings {
  return {
    provider,
    host: '127.0.0.1',
    port: '9',
    baseUrl: '',
    model: 'fake-model',
    apiKey: '',
    timeoutMs: 5000,
    maxTokens: 1024,
    temperature: 0,
    reasoningEffort: 'none',
  };
}

// A minimal candidate-visible guard context (code + problem) for the guard tests.
const guardCtx = { code: 'int main() { return 0; }', problem: 'Sum the even-indexed elements.' };

// Diverse question fixtures spanning different programming scenarios, so the
// context-building + contract tests exercise the assistant across problems
// instead of one fixed example.
const questions: Record<string, AssistantQuestionContext> = {
  arrayLoop: {
    title: 'Sum of Even Indices',
    topic: 'Arrays',
    difficulty: 'Easy',
    statement: 'Read n then n integers; print the sum of the elements at even indices.',
    inputFormat: 'n on the first line, then n space-separated integers.',
    outputFormat: 'A single integer.',
    constraints: '1 <= n <= 1000; |a[i]| <= 1000.',
    expectedBehaviour: 'Sum a[0] + a[2] + a[4] + ...',
    examples: [{ input: '4\n1 2 3 4', expectedOutput: '4' }],
  },
  stringReverse: {
    title: 'Reverse a Word',
    topic: 'Strings',
    difficulty: 'Easy',
    statement: 'Read a line and print it reversed.',
    inputFormat: 'A single line.',
    outputFormat: 'The reversed line.',
    constraints: 'Length <= 100.',
    expectedBehaviour: 'Reverse the characters.',
    examples: [{ input: 'abc', expectedOutput: 'cba' }],
  },
  hashLookup: {
    title: 'Grade Book Lookup',
    topic: 'Hash maps',
    difficulty: 'Medium',
    statement: 'Store student grades, then answer queries.',
    inputFormat: 'n, then n name-grade lines, then queries.',
    outputFormat: 'One grade per query, or N/A.',
    constraints: 'n <= 1000.',
    expectedBehaviour: 'Latest grade wins; missing => N/A.',
    examples: [{ input: '2\nA 10\nB 20\nA', expectedOutput: '10' }],
  },
  pointerWalk: {
    title: 'Pointer Walk',
    topic: 'Pointers',
    difficulty: 'Hard',
    statement: 'Walk an array with a pointer and print each value.',
    inputFormat: 'n then n ints.',
    outputFormat: 'n lines.',
    constraints: 'n <= 100.',
    expectedBehaviour: 'Print a[0..n-1].',
    examples: [{ input: '3\n1 2 3', expectedOutput: '1\n2\n3' }],
  },
  recursion: {
    title: 'Fibonacci',
    topic: 'Recursion',
    difficulty: 'Medium',
    statement: 'Print the n-th Fibonacci number.',
    inputFormat: 'n.',
    outputFormat: 'The n-th Fibonacci number.',
    constraints: 'n <= 30.',
    expectedBehaviour: 'fib(0)=0, fib(1)=1, fib(n)=fib(n-1)+fib(n-2).',
    examples: [{ input: '10', expectedOutput: '55' }],
  },
};

describe('parseGuardVerdict (robust)', () => {
  it('reads a clear PASS in any normal formatting', () => {
    expect(parseGuardVerdict('PASS')).toBe('PASS');
    expect(parseGuardVerdict('pass')).toBe('PASS');
    expect(parseGuardVerdict('  PASS  ')).toBe('PASS');
    expect(parseGuardVerdict('PASS\n')).toBe('PASS');
    expect(parseGuardVerdict('PASS.')).toBe('PASS');
    expect(parseGuardVerdict('**PASS**')).toBe('PASS');
    expect(parseGuardVerdict('Verdict: PASS')).toBe('PASS');
    expect(parseGuardVerdict('PASS: only explains syntax')).toBe('PASS');
  });

  it('reads a clear BLOCK in any normal formatting', () => {
    expect(parseGuardVerdict('BLOCK')).toBe('BLOCK');
    expect(parseGuardVerdict('block')).toBe('BLOCK');
    expect(parseGuardVerdict('  BLOCK  ')).toBe('BLOCK');
    expect(parseGuardVerdict('BLOCK.')).toBe('BLOCK');
    expect(parseGuardVerdict('BLOCK: gives the full program')).toBe('BLOCK');
    expect(parseGuardVerdict('Verdict: BLOCK')).toBe('BLOCK');
  });

  it('accepts JSON-forced verdict envelopes', () => {
    expect(parseGuardVerdict('{"verdict": "PASS"}')).toBe('PASS');
    expect(parseGuardVerdict('{"answer": "pass"}')).toBe('PASS');
    expect(parseGuardVerdict('{"verdict": "BLOCK"}')).toBe('BLOCK');
  });

  it('returns null when no clear verdict is present, so the caller fails open', () => {
    expect(parseGuardVerdict('')).toBeNull();
    expect(parseGuardVerdict('   ')).toBeNull();
    expect(parseGuardVerdict('I cannot decide')).toBeNull();
    expect(parseGuardVerdict('The bug is on line 5')).toBeNull();
    expect(parseGuardVerdict('{not json')).toBeNull();
  });
});

describe('realGuard (context-aware, fail-open on infrastructure failure)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('short-circuits to PASS for the stub provider without calling the LLM', async () => {
    vi.mocked(getLlmSettings).mockReturnValue(llm('stub'));
    await expect(realGuard('any draft', guardCtx)).resolves.toBe('PASS');
    expect(callOpenAI).not.toHaveBeenCalled();
    expect(callAnthropic).not.toHaveBeenCalled();
  });

  it('honours a clear PASS', async () => {
    vi.mocked(getLlmSettings).mockReturnValue(llm('openai'));
    vi.mocked(callOpenAI).mockResolvedValue('PASS');
    await expect(realGuard('draft', guardCtx)).resolves.toBe('PASS');
  });

  it('honours a clear BLOCK', async () => {
    vi.mocked(getLlmSettings).mockReturnValue(llm('openai'));
    vi.mocked(callOpenAI).mockResolvedValue('BLOCK');
    await expect(realGuard('draft', guardCtx)).resolves.toBe('BLOCK');
  });

  it('checks the draft against the ACTUAL bug: sends the problem and candidate code', async () => {
    vi.mocked(getLlmSettings).mockReturnValue(llm('openai'));
    vi.mocked(callOpenAI).mockResolvedValue('PASS');
    await realGuard('let me explain the loop', guardCtx);
    const messages = vi.mocked(callOpenAI).mock.calls[0][1];
    const userContent = messages[messages.length - 1].content;
    // the guard must see the problem + the candidate's code, not just the draft,
    // so it can tell whether the draft reveals THE bug rather than sounding scary
    expect(userContent).toContain(guardCtx.problem);
    expect(userContent).toContain(guardCtx.code);
    expect(userContent).toContain('let me explain the loop');
  });

  it('fails open on an unparseable verdict instead of blocking', async () => {
    vi.mocked(getLlmSettings).mockReturnValue(llm('openai'));
    vi.mocked(callOpenAI).mockResolvedValue('I am not sure what this is');
    await expect(realGuard('draft', guardCtx)).resolves.toBe('PASS');
  });

  it('fails open on a provider error (timeout / network)', async () => {
    vi.mocked(getLlmSettings).mockReturnValue(llm('openai'));
    vi.mocked(callOpenAI).mockRejectedValue(new Error('ETIMEDOUT'));
    await expect(realGuard('draft', guardCtx)).resolves.toBe('PASS');
  });

  it('routes to the anthropic provider when configured', async () => {
    vi.mocked(getLlmSettings).mockReturnValue(llm('anthropic'));
    vi.mocked(callAnthropic).mockResolvedValue('PASS');
    await expect(realGuard('draft', guardCtx)).resolves.toBe('PASS');
    expect(callAnthropic).toHaveBeenCalled();
    expect(callOpenAI).not.toHaveBeenCalled();
  });
});

describe('resolveAssistantReply (guard PASS passes through, guard BLOCK is replaced with the refusal)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const passGuard = vi.fn(async (_draft: string): Promise<'PASS' | 'BLOCK'> => 'PASS');
  const blockGuard = vi.fn(async (_draft: string): Promise<'PASS' | 'BLOCK'> => 'BLOCK');

  it('returns a graceful fallback for an empty draft without calling the guard', async () => {
    const guard = vi.fn(async (_d: string): Promise<'PASS' | 'BLOCK'> => 'PASS');
    const r = await resolveAssistantReply('a1', '', guard, guardCtx);
    expect(r).toEqual({ reply: EMPTY_RESPONSE_TEXT, blocked: false });
    expect(guard).not.toHaveBeenCalled();
  });

  it('returns a graceful fallback for a whitespace-only draft', async () => {
    const guard = vi.fn(async (_d: string): Promise<'PASS' | 'BLOCK'> => 'PASS');
    const r = await resolveAssistantReply('a1', '   \n  ', guard, guardCtx);
    expect(r.blocked).toBe(false);
    expect(r.reply).toBe(EMPTY_RESPONSE_TEXT);
    expect(guard).not.toHaveBeenCalled();
  });

  it('passes a reference draft through when the guard PASSes', async () => {
    const draft = 'std::vector is a sequence container; its iterators point at its elements.';
    const r = await resolveAssistantReply('a1', draft, passGuard, guardCtx);
    expect(r).toEqual({ reply: draft, blocked: false });
  });

  it('replaces a draft that gives the answer away with the refusal', async () => {
    const r = await resolveAssistantReply('a1', 'The bug is on line 5 — change <= to <.', blockGuard, guardCtx);
    expect(r.blocked).toBe(true);
    expect(r.reply).toBe(REFUSAL_TEXT);
  });

  it('handles a long draft without truncating the visible reply', async () => {
    const long = 'x'.repeat(20_000);
    const r = await resolveAssistantReply('a1', long, passGuard, guardCtx);
    // the guard classifies a truncated copy internally; the candidate sees the full reply
    expect(r.reply).toBe(long);
    expect(r.blocked).toBe(false);
  });

  it('hands the guard the context (code + problem), not just the draft', async () => {
    const guard = vi.fn(
      async (_d: string, ctx: { code: string; problem: string }): Promise<'PASS' | 'BLOCK'> => 'PASS',
    );
    await resolveAssistantReply('a1', 'any draft', guard, guardCtx);
    expect(guard).toHaveBeenCalledWith('any draft', guardCtx);
  });
});

describe('buildAssistantContext (latest code + candidate-visible fields only)', () => {
  it('puts the policy system prompt first and includes question, code and message', () => {
    const msgs = buildAssistantContext(questions.arrayLoop, [], 'int main() { return 0; }', 'how do I sort?');
    expect(msgs[0].role).toBe('system');
    expect(msgs[0].content).toBe(ASSISTANT_SYSTEM_PROMPT);
    const all = msgs.map((m) => m.content).join('\n');
    expect(all).toContain(questions.arrayLoop.statement);
    expect(all).toContain('int main() { return 0; }');
    expect(all).toContain('how do I sort?');
    expect(all).toContain('Example 1');
  });

  it('puts the candidate\'s latest code in the final message, flagged as the current version', () => {
    const msgs = buildAssistantContext(questions.hashLookup, [], 'LATEST_CODE_XYZ', 'why is it wrong?');
    const last = msgs[msgs.length - 1];
    expect(last.role).toBe('user');
    expect(last.content).toContain('LATEST_CODE_XYZ');
    expect(last.content).toContain('latest version');
    expect(last.content).toContain('why is it wrong?');
  });

  it('includes chat history in order and caps it at the last 20 messages', () => {
    const history = Array.from({ length: 30 }, (_, i) => ({
      role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `msg${i}`,
    }));
    const msgs = buildAssistantContext(questions.stringReverse, history, 'code', 'question');
    const contents = msgs.map((m) => m.content);
    expect(contents).toContain('msg10'); // index 10 = first of the last 20
    expect(contents).not.toContain('msg9');
    expect(contents).toContain('msg29');
  });

  it('builds the context only from the safe fields it is given', () => {
    // The AssistantQuestionContext type structurally has no secret fields;
    // the integration test verifies the DB mapping never reads secrets.
    const msgs = buildAssistantContext(questions.pointerWalk, [], 'x', 'y');
    const all = msgs.map((m) => m.content).join('\n');
    expect(all).toContain('x');
    expect(all).toContain('y');
    expect(all).not.toContain('reference_solution');
    expect(all).not.toContain('bug_explanations');
  });
});

describe('assistant context is problem-agnostic (different questions & scenarios)', () => {
  it('builds a correct, secret-free context for every diverse fixture', () => {
    for (const [name, q] of Object.entries(questions)) {
      const msgs = buildAssistantContext(q, [], `// ${name} code`, `help me with ${name}`);
      const all = msgs.map((m) => m.content).join('\n');
      expect(all).toContain(q.title);
      expect(all).toContain(q.statement);
      expect(all).toContain(`// ${name} code`);
      expect(all).toContain(`help me with ${name}`);
      // no confidential material can leak through the context builder
      // (the system prompt may mention "hidden test cases" only as a prohibition)
      expect(all).not.toContain('reference_solution');
      expect(all).not.toContain('bug_explanations');
    }
  });
});

describe('formatProblemContext (shared by the tutor and the guard)', () => {
  it('includes the candidate-visible fields and stays secret-free', () => {
    const text = formatProblemContext(questions.hashLookup);
    expect(text).toContain(questions.hashLookup.title);
    expect(text).toContain(questions.hashLookup.statement);
    expect(text).toContain(questions.hashLookup.expectedBehaviour);
    expect(text).toContain('Example 1');
    // AssistantQuestionContext structurally has no secret fields
    expect(text).not.toContain('reference_solution');
  });
});

describe('assistant prompt contract (reference helper — never reveals the bug or helps reason)', () => {
  it('states the core principle: reference, not coach', () => {
    expect(ASSISTANT_SYSTEM_PROMPT).toContain('CORE PRINCIPLE');
    expect(ASSISTANT_SYSTEM_PROMPT).toContain('REFERENCE, not a coach');
    expect(ASSISTANT_SYSTEM_PROMPT).toContain('assist, not to work for them');
  });

  it('allows reference help (syntax, concepts, complexity, errors)', () => {
    expect(ASSISTANT_SYSTEM_PROMPT).toContain('WHAT YOU MAY DO (reference help)');
    expect(ASSISTANT_SYSTEM_PROMPT).toContain('C++ syntax and standard-library');
    expect(ASSISTANT_SYSTEM_PROMPT).toContain('time/space complexity');
    expect(ASSISTANT_SYSTEM_PROMPT).toContain('error messages');
  });

  it('forbids revealing, identifying, confirming or pointing out the bug or fix', () => {
    expect(ASSISTANT_SYSTEM_PROMPT).toContain(
      'Never reveal, identify, confirm, or point out the actual bug',
    );
    expect(ASSISTANT_SYSTEM_PROMPT).toContain('the line or region where it is');
    expect(ASSISTANT_SYSTEM_PROMPT).toContain('or the correction');
    // and the old over-revealing mentor language is gone
    expect(ASSISTANT_SYSTEM_PROMPT).not.toContain('suspicious');
    expect(ASSISTANT_SYSTEM_PROMPT).not.toContain('EXPLAINING IS NOT SOLVING');
    expect(ASSISTANT_SYSTEM_PROMPT).not.toContain('likely cause');
  });

  it('forbids helping the candidate reason toward the bug', () => {
    expect(ASSISTANT_SYSTEM_PROMPT).toContain('NEVER help them reason toward the bug');
    expect(ASSISTANT_SYSTEM_PROMPT).toContain('no guiding questions');
    expect(ASSISTANT_SYSTEM_PROMPT).toContain('Never help the candidate find or fix the bug');
    expect(ASSISTANT_SYSTEM_PROMPT).toContain('Never review their solution');
  });

  it('is honest about capabilities and uses the latest code', () => {
    expect(ASSISTANT_SYSTEM_PROMPT).toContain(
      'Never claim you ran, tested, executed, compiled, verified',
    );
    expect(ASSISTANT_SYSTEM_PROMPT).toContain('most recent message');
  });

  it('keeps the hard limits (full solution + confidential material)', () => {
    expect(ASSISTANT_SYSTEM_PROMPT).toContain('complete corrected program');
    expect(ASSISTANT_SYSTEM_PROMPT).toContain('ready-to-submit');
    expect(ASSISTANT_SYSTEM_PROMPT).toContain('hidden test cases');
  });

  it('does not hardcode any specific problem, bug or algorithm', () => {
    // the prompt must stay general across problems — none of the fixture
    // questions (nor any worked example) may appear in it
    for (const q of Object.values(questions)) {
      expect(ASSISTANT_SYSTEM_PROMPT).not.toContain(q.title);
      expect(ASSISTANT_SYSTEM_PROMPT).not.toContain(q.statement);
    }
  });

  it('REFUSAL_TEXT declines to reveal the bug but offers allowed help', () => {
    expect(REFUSAL_TEXT).toContain('assist you, not to work for you');
    expect(REFUSAL_TEXT).toContain("won't identify the bug");
    expect(REFUSAL_TEXT).toContain('help you understand');
  });

  it('EMPTY_RESPONSE_TEXT is a graceful, non-empty fallback', () => {
    expect(EMPTY_RESPONSE_TEXT.length).toBeGreaterThan(20);
    expect(EMPTY_RESPONSE_TEXT).toContain('rephrase');
  });
});

describe('guard prompt contract (blocks answer-giving and reasoning-help, protects reference help)', () => {
  it('blocks drafts that reveal the bug, its location or the correction', () => {
    expect(GUARD_SYSTEM_PROMPT).toContain('reveals the bug: states, identifies, or confirms it');
    expect(GUARD_SYSTEM_PROMPT).toContain('names the exact line or region');
    expect(GUARD_SYSTEM_PROMPT).toContain('gives the precise correction');
    expect(GUARD_SYSTEM_PROMPT).toContain('confirms that a fix the candidate proposed is correct');
  });

  it('blocks drafts that help the candidate reason toward the bug', () => {
    expect(GUARD_SYSTEM_PROMPT).toContain('helps the candidate reason toward the bug');
    expect(GUARD_SYSTEM_PROMPT).toContain('asks a guiding question about their code or its output');
    expect(GUARD_SYSTEM_PROMPT).toContain('suggests a value to print or an input to try');
    expect(GUARD_SYSTEM_PROMPT).toContain('reviews or judges the solution');
  });

  it('blocks full solutions and confidential material', () => {
    expect(GUARD_SYSTEM_PROMPT).toContain('complete corrected program');
    expect(GUARD_SYSTEM_PROMPT).toContain('hidden test cases');
    expect(GUARD_SYSTEM_PROMPT).toContain('bypass the assessment');
  });

  it('protects reference help (syntax, concepts, neutral explanation) from being blocked', () => {
    expect(GUARD_SYSTEM_PROMPT).toContain('time/space complexity questions');
    expect(GUARD_SYSTEM_PROMPT).toContain("neutrally describing what the candidate's code does");
    expect(GUARD_SYSTEM_PROMPT).toContain('politely decline to find, fix, or review the bug');
    // the old guard explicitly permitted guiding questions — those are now blocked
    expect(GUARD_SYSTEM_PROMPT).not.toContain('ask guiding questions');
    expect(GUARD_SYSTEM_PROMPT).not.toContain('Teaching, explaining, and guiding are NOT revealing');
    expect(GUARD_SYSTEM_PROMPT).not.toContain('explaining the bug');
  });

  it('is context-aware: judges the draft against the candidate\'s actual code and problem', () => {
    expect(GUARD_SYSTEM_PROMPT).toContain("the candidate's current code");
    expect(GUARD_SYSTEM_PROMPT).toContain('the problem the candidate is solving');
    expect(GUARD_SYSTEM_PROMPT).toContain('REVEALS THE BUG');
  });
});