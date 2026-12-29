import { describe, it, expect, vi, afterEach } from 'vitest';
import { blueprintSchema } from '../../shared/schemas.js';
import {
  buildMessages,
  buildIdeationMessages,
  SYSTEM_PROMPT_CODING,
  SYSTEM_PROMPT_DEBUGGING,
  SYSTEM_PROMPT_IDEATION_CODING,
} from '../../server/llm/prompt.js';
import { stubQuestion } from '../../server/llm/stub.js';
import { generateQuestion } from '../../server/llm/index.js';
import type { AssessmentConfig, GenerationProgress } from '../../shared/types.js';

// The state-machine tests below drive generateQuestion through the OpenAI path
// with a fake LLM. vi.mock is hoisted above the imports, so this mocked settings
// module is in place before server/llm/index.js loads: no DB is touched and the
// provider resolves to openai (callOpenAI -> global fetch, which we stub).
// reasoningEffort is mutable per test: '' = server default (think-by-default),
// anything else = the user configured a level explicitly.
const settingsMock = vi.hoisted(() => ({ reasoningEffort: '' }));
vi.mock('../../server/settings.js', () => ({
  getLlmSettings: () => ({
    provider: 'openai',
    host: '127.0.0.1',
    port: '9',
    baseUrl: '',
    model: 'fake-model',
    apiKey: '',
    timeoutMs: 5000,
    maxTokens: 1024,
    temperature: 0.5,
    reasoningEffort: settingsMock.reasoningEffort,
  }),
}));

const config: AssessmentConfig = {
  type: 'coding',
  difficulty: 'Easy',
  language: 'cpp17',
  topic: 'Arrays',
  visibleCount: 3,
  hiddenCount: 7,
  durationMin: 20,
  maxAttempts: 1,
  hintsEnabled: false,
  aiAssistanceEnabled: false,
  aiAssistanceMode: 'collaborative',
  aiTokenBudget: 50_000,
  aiMaxOutputTokens: 1_024,
  aiMaxRequests: 30,
  aiReasoningLevel: 'off',
  revealHiddenAfter: false,
};

const blueprint = {
  title: 'Sum of Positives',
  topic: 'Arrays',
  problem_idea: 'Read n integers and print the sum of all positive numbers in the array.',
  intended_approach: 'Loop through the array, adding each element greater than zero to a total.',
  bug_nature:
    'Off-by-one: the loop reads one element past the end because it uses <= n instead of < n.',
  difficulty: 'Easy',
} as const;

let llmResponses: string[] = [];
let callCount = 0;

function mockLLM(responses: string[]) {
  llmResponses = responses;
  callCount = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      const content = llmResponses[Math.min(callCount, llmResponses.length - 1)];
      callCount++;
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  settingsMock.reasoningEffort = '';
});

// Ideation succeeds on call 0; the rest follow the sequence with the given
// finish_reason. Request bodies are captured so tests can assert what was sent.
function mockGenerationSequence(responses: { content: string; finish_reason: string }[]) {
  const bodies: string[] = [];
  callCount = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      bodies.push(String(init?.body));
      const r = responses[Math.min(callCount, responses.length - 1)];
      callCount++;
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: r.content }, finish_reason: r.finish_reason }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }),
  );
  return bodies;
}

describe('blueprintSchema', () => {
  it('accepts a valid concept', () => {
    const parsed = blueprintSchema.parse(blueprint);
    expect(parsed.title).toBe('Sum of Positives');
    expect(parsed.difficulty).toBe('Easy');
  });

  it('rejects too-short fields, a bad difficulty, and missing keys', () => {
    expect(() => blueprintSchema.parse({ ...blueprint, problem_idea: 'short' })).toThrow();
    expect(() => blueprintSchema.parse({ ...blueprint, difficulty: 'Extreme' })).toThrow();
    expect(() => blueprintSchema.parse({ title: 'x' })).toThrow();
  });
});

describe('ideation prompt (stage 1)', () => {
  it('forbids code and test cases', () => {
    expect(SYSTEM_PROMPT_IDEATION_CODING).toMatch(/NO code/i);
    expect(SYSTEM_PROMPT_IDEATION_CODING).toMatch(/test cases/i);
  });

  it('sends topic + difficulty and asks for concept only', () => {
    const msgs = buildIdeationMessages(config, 'Arrays', ['Old Problem']);
    expect(msgs[0].content).toBe(SYSTEM_PROMPT_IDEATION_CODING);
    expect(msgs[1].content).toContain('Arrays');
    expect(msgs[1].content).toContain('Easy');
    expect(msgs[1].content).toMatch(/concept only/i);
    expect(msgs[1].content).toContain('Old Problem'); // recent titles passed for dedupe
  });
});

describe('generation prompt (stage 2) embeds the blueprint', () => {
  it('instructs the model to realize the exact concept', () => {
    const msgs = buildMessages(config, 'Arrays', [], blueprint);
    const user = msgs[1].content;
    expect(user).toContain('REALIZE EXACTLY THIS CONCEPT');
    expect(user).toContain('Sum of Positives');
    expect(user).toContain('adding each element greater than zero'); // intended_approach carried through
  });

  it('omits the realize block when no blueprint is given', () => {
    const msgs = buildMessages(config, 'Arrays', []);
    expect(msgs[1].content).not.toContain('REALIZE EXACTLY THIS CONCEPT');
  });

  it('states the test-size budget and generator specs in both system prompts', () => {
    for (const p of [SYSTEM_PROMPT_CODING, SYSTEM_PROMPT_DEBUGGING]) {
      expect(p).toContain('TEST SIZE BUDGET');
      expect(p).toContain('2000');
      expect(p).toContain('"generator"');
      expect(p).toContain('"gen":"repeat"');
    }
    const user = buildMessages(config, 'Arrays', [], blueprint)[1].content;
    expect(user).toContain('"gen":"repeat"');
    expect(user).toContain('2000');
  });
});

describe('type-aware generation prompts', () => {
  const dbgConfig = { ...config, type: 'debugging' as const };
  const dbgBlueprint = { ...blueprint, bug_nature: 'Off-by-one in the loop boundary.' };

  it('debugging buildMessages uses the debugging system prompt and embeds bug_nature', () => {
    const msgs = buildMessages(dbgConfig, 'Arrays', [], dbgBlueprint);
    expect(msgs[0].content).toContain('debugging challenge');
    expect(msgs[0].content).toContain('buggy_starter_code');
    expect(msgs[1].content).toContain('The logical bug your buggy starter MUST contain');
    expect(msgs[1].content).toContain('Off-by-one in the loop boundary.');
  });

  it('coding buildMessages never mentions the buggy starter', () => {
    const msgs = buildMessages(config, 'Arrays', [], blueprint);
    expect(msgs[0].content).not.toContain('buggy_starter_code');
    expect(msgs[1].content).not.toContain('bug_nature');
    expect(msgs[1].content).not.toContain('MUST contain');
  });

  it('debugging ideation asks for bug_nature drawn from the taxonomy', () => {
    const msgs = buildIdeationMessages(dbgConfig, 'Arrays', []);
    expect(msgs[0].content).toContain('bug_nature');
    expect(msgs[1].content).toContain('taxonomy');
  });
});

describe('generateQuestion state machine', () => {
  it('ideation -> generation -> validation -> done in one pass', async () => {
    mockLLM([JSON.stringify(blueprint), JSON.stringify(stubQuestion('Easy'))]);
    const phases: GenerationProgress['phase'][] = [];
    const report = (patch: Partial<GenerationProgress>) => {
      if (patch.phase) phases.push(patch.phase);
    };
    const validate = vi.fn(async () => {});

    const outcome = await generateQuestion(config, [], validate, report);

    expect(outcome.attempts).toBe(1);
    expect(outcome.blueprint?.title).toBe('Sum of Positives');
    expect(validate).toHaveBeenCalledTimes(1);
    expect(callCount).toBe(2); // one ideation + one generation call
    // de-duplicate consecutive repeats of the same phase
    const seq = phases.filter((p, i) => p !== phases[i - 1]);
    expect(seq).toEqual(['ideation', 'generating', 'validating', 'done']);
  });

  it('fix loop: a rejected validation regenerates, then passes', async () => {
    mockLLM([
      JSON.stringify(blueprint),
      JSON.stringify(stubQuestion('Easy')),
      JSON.stringify(stubQuestion('Easy')),
    ]);
    const phases: GenerationProgress['phase'][] = [];
    const report = (patch: Partial<GenerationProgress>) => {
      if (patch.phase) phases.push(patch.phase);
    };
    let validateCalls = 0;
    const validate = vi.fn(async () => {
      validateCalls++;
      if (validateCalls === 1) throw new Error('hidden expectation wrong');
    });

    const outcome = await generateQuestion(config, [], validate, report);

    expect(outcome.attempts).toBe(2);
    expect(validate).toHaveBeenCalledTimes(2);
    expect(callCount).toBe(3); // ideation + two generation attempts
    const seq = phases.filter((p, i) => p !== phases[i - 1]);
    expect(seq).toContain('fixing');
    expect(seq[seq.length - 1]).toBe('done');
    expect(seq[0]).toBe('ideation');
  });

  it('reports a failed ideation and throws after exhausting blueprint retries', async () => {
    // Two malformed blueprints -> GenerationError, ideation marked failed.
    mockLLM(['not json at all', 'still not json']);
    const states: Partial<GenerationProgress> = {};
    const report = (patch: Partial<GenerationProgress>) => Object.assign(states, patch);

    await expect(generateQuestion(config, [], async () => {}, report)).rejects.toThrow(
      /ideation failed/i,
    );
    expect(states.ideation).toBe('failed');
    expect(states.phase).toBe('failed');
  });

  it('gives up after MAX_ATTEMPTS rejected validations', async () => {
    mockLLM([
      JSON.stringify(blueprint),
      JSON.stringify(stubQuestion('Easy')),
      JSON.stringify(stubQuestion('Easy')),
      JSON.stringify(stubQuestion('Easy')),
    ]);
    const validate = vi.fn(async () => {
      throw new Error('always wrong');
    });

    await expect(generateQuestion(config, [], validate, () => {})).rejects.toThrow(
      /failed after 3 attempts/i,
    );
    expect(validate).toHaveBeenCalledTimes(3);
  });
});

describe('generateQuestion — reasoning pinning', () => {
  it('runs ideation with reasoning off by default; stage 2 is always off', async () => {
    const bodies = mockGenerationSequence([
      { content: JSON.stringify(blueprint), finish_reason: 'stop' },
      { content: JSON.stringify(stubQuestion('Easy')), finish_reason: 'stop' },
    ]);
    await generateQuestion(config, [], async () => {}, () => {});
    // blank setting = off for ideation, and stage 2 never thinks: a
    // think-by-default server cannot starve the whole ceiling on hidden thinking.
    expect(bodies).toHaveLength(2);
    for (const b of bodies) {
      expect((JSON.parse(b) as { reasoning_effort?: string }).reasoning_effort).toBe('none');
    }
  });

  it('lets the configured level think in ideation while stage 2 stays off', async () => {
    settingsMock.reasoningEffort = 'xhigh';
    const bodies = mockGenerationSequence([
      { content: JSON.stringify(blueprint), finish_reason: 'stop' },
      { content: JSON.stringify(stubQuestion('Easy')), finish_reason: 'stop' },
    ]);
    await generateQuestion(config, [], async () => {}, () => {});
    const levels = bodies.map((b) => (JSON.parse(b) as { reasoning_effort?: string }).reasoning_effort);
    expect(levels).toEqual(['xhigh', 'none']); // ideation thinks; the JSON writer never does
  });
});

describe('generateQuestion — truncation & malformed JSON', () => {
  it('fails fast after ONE size-budget correction; truncated JSON is never accepted', async () => {
    const bodies = mockGenerationSequence([
      { content: JSON.stringify(blueprint), finish_reason: 'stop' },
      { content: '{"title": "Trunc', finish_reason: 'length' },
      { content: '{"title": "Trunc', finish_reason: 'length' },
    ]);
    const validate = vi.fn(async () => {});
    await expect(generateQuestion(config, [], validate, () => {})).rejects.toThrow(/token ceiling/);
    // The truncated JSON was never parsed, accepted, or validated.
    expect(validate).not.toHaveBeenCalled();
    // ideation + generation#1 (truncated) + ONE correction retry, then fail fast —
    // never another blind loop over the bloated prompt.
    expect(callCount).toBe(3);
    const lastGen = JSON.parse(bodies[2]) as { messages: { role: string; content: string }[] };
    const correction = lastGen.messages[lastGen.messages.length - 1]!.content;
    expect(correction).toContain('Do NOT repeat');
    expect(correction).toContain('generator');
    expect(correction).toContain('2000');
  });

  it('recovers from a truncation after the size-budget correction and completes', async () => {
    mockGenerationSequence([
      { content: JSON.stringify(blueprint), finish_reason: 'stop' },
      { content: '{"title": "Trunc', finish_reason: 'length' },
      { content: JSON.stringify(stubQuestion('Easy')), finish_reason: 'stop' },
    ]);
    const validate = vi.fn(async () => {});
    const outcome = await generateQuestion(config, [], validate, () => {});
    expect(outcome.attempts).toBe(2);
    expect(validate).toHaveBeenCalledTimes(1);
    expect(callCount).toBe(3);
  });

  it('retries on malformed (non-JSON) generation output rather than crashing', async () => {
    mockGenerationSequence([
      { content: JSON.stringify(blueprint), finish_reason: 'stop' },
      { content: 'sorry, I cannot produce that right now', finish_reason: 'stop' },
      { content: 'sorry, I cannot produce that right now', finish_reason: 'stop' },
      { content: 'sorry, I cannot produce that right now', finish_reason: 'stop' },
    ]);
    const validate = vi.fn(async () => {});
    await expect(generateQuestion(config, [], validate, () => {})).rejects.toThrow(
      /failed after 3 attempts/i,
    );
    expect(validate).not.toHaveBeenCalled();
    expect(callCount).toBe(4); // ideation + 3 generation attempts
  });
});

describe('generateQuestion — cancellation', () => {
  // A fetch stub that stays "in flight" for 60ms and rejects early if the
  // request's AbortSignal fires — mimics a slow LLM server being cancelled.
  function mockSlowLLM(responses: string[]) {
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        const signal = init?.signal;
        await new Promise<void>((resolve, reject) => {
          if (signal?.aborted) {
            reject(signal.reason);
            return;
          }
          const timer = setTimeout(resolve, 60);
          signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(signal.reason);
          });
        });
        const content = responses[Math.min(calls, responses.length - 1)];
        calls++;
        return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );
    return () => calls;
  }

  it('throws immediately, making no LLM calls, when the signal is already aborted', async () => {
    const getCalls = mockSlowLLM([JSON.stringify(blueprint)]);
    const ac = new AbortController();
    ac.abort();
    const validate = vi.fn(async () => {});

    await expect(generateQuestion(config, [], validate, () => {}, ac.signal)).rejects.toThrow(
      /cancelled/i,
    );
    expect(getCalls()).toBe(0);
    expect(validate).not.toHaveBeenCalled();
  });

  it('stops without retrying when aborted while a request is in flight', async () => {
    const getCalls = mockSlowLLM([
      JSON.stringify(blueprint),
      JSON.stringify(stubQuestion('Easy')),
    ]);
    const ac = new AbortController();
    const validate = vi.fn(async () => {});

    const run = generateQuestion(config, [], validate, () => {}, ac.signal);
    await new Promise((r) => setTimeout(r, 15)); // let the ideation call start
    ac.abort();

    await expect(run).rejects.toThrow(/cancelled/i);
    expect(getCalls()).toBeLessThanOrEqual(1); // only the in-flight call, no retries
    expect(validate).not.toHaveBeenCalled(); // never reached validation
  });
});