import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  extractJson,
  callOpenAI,
  callAnthropic,
  LlmError,
  resolveBaseUrl,
  stripInlineReasoning,
} from '../../server/llm/providers.js';
import { stubQuestion } from '../../server/llm/stub.js';
import { generatedQuestionSchema } from '../../shared/schemas.js';
import type { LlmSettings } from '../../shared/types.js';

const baseSettings: LlmSettings = {
  provider: 'openai',
  host: '10.0.0.5',
  port: '11434',
  baseUrl: '',
  model: 'test-model',
  apiKey: '',
  timeoutMs: 5000,
  maxTokens: 1024,
  temperature: 0.5,
  reasoningEffort: '',
};

function mockFetchOnce(impl: (url: string, init?: RequestInit) => Promise<Response>) {
  const fn = vi.fn(impl);
  vi.stubGlobal('fetch', fn);
  return fn;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('resolveBaseUrl', () => {
  it('builds openai-style base with /v1', () => {
    expect(resolveBaseUrl(baseSettings, 'openai')).toBe('http://10.0.0.5:11434/v1');
  });
  it('builds anthropic-style base without /v1', () => {
    expect(resolveBaseUrl(baseSettings, 'anthropic')).toBe('http://10.0.0.5:11434');
  });
  it('prefers baseUrl override', () => {
    expect(resolveBaseUrl({ ...baseSettings, baseUrl: 'http://x:1/y/' }, 'openai')).toBe('http://x:1/y');
  });
  it('throws a config error when no host/port is set', () => {
    expect(() => resolveBaseUrl({ ...baseSettings, host: '', port: '' }, 'openai')).toThrow(LlmError);
  });
});

describe('extractJson', () => {
  it('extracts a plain object', () => {
    expect(extractJson('{"a":1}')).toBe('{"a":1}');
  });
  it('strips markdown fences', () => {
    expect(extractJson('```json\n{"a":1}\n```')).toBe('{"a":1}');
  });
  it('extracts an object embedded in prose', () => {
    expect(extractJson('Sure! Here you go: {"a":1} hope that helps')).toBe('{"a":1}');
  });
  it('throws when there is no JSON', () => {
    expect(() => extractJson('no json here')).toThrow(/no JSON object/);
  });
});

describe('stripInlineReasoning (thinking never reaches the candidate)', () => {
  it('removes <think>...</think> blocks, including multiline ones', () => {
    expect(stripInlineReasoning('<think>hidden\nreasoning here</think>The answer is 42.')).toBe(
      'The answer is 42.',
    );
  });
  it('removes <thinking>...</thinking> and is case-insensitive', () => {
    expect(stripInlineReasoning('<THINKING>hmm</THINKING>Answer: yes')).toBe('Answer: yes');
  });
  it('removes multiple blocks', () => {
    expect(stripInlineReasoning('<think>a</think>mid<think>b</think>end')).toBe('midend');
  });
  it('leaves ordinary content untouched', () => {
    const clean = '## Explanation\n\nThe loop condition is wrong.\n```cpp\nif (x > 0)\n```';
    expect(stripInlineReasoning(clean)).toBe(clean);
  });
  it('callOpenAI strips inline reasoning from the response content', async () => {
    mockFetchOnce(async () =>
      jsonResponse({
        choices: [
          { message: { content: '<think>let me reason about this...</think>Use < instead of <=.' } },
        ],
      }),
    );
    const out = await callOpenAI(baseSettings, [{ role: 'user', content: 'hi' }], false);
    expect(out).toBe('Use < instead of <=.');
    expect(out).not.toContain('think');
  });
});

describe('callOpenAI', () => {
  it('names the effective ceiling when reasoning starves the output', async () => {
    mockFetchOnce(async () =>
      jsonResponse({
        choices: [{ message: { content: '' }, finish_reason: 'length' }],
        usage: {
          prompt_tokens: 10,
          completion_tokens: 64,
          completion_tokens_details: { reasoning_tokens: 64 },
        },
      }),
    );
    // The message must state max_tokens=64 (the clamped ceiling) — telling the
    // user to raise Settings alone would be a lie: the operation budget caps it.
    await expect(
      callOpenAI({ ...baseSettings, maxTokens: 64 }, [{ role: 'user', content: 'x' }]),
    ).rejects.toThrow(/max_tokens=64/);
  });

  it('posts to /chat/completions and reads choices[0].message.content', async () => {
    const fetchMock = mockFetchOnce(async () =>
      jsonResponse({ choices: [{ message: { content: '{"ok":true}' } }] }),
    );
    const out = await callOpenAI(baseSettings, [{ role: 'user', content: 'hi' }]);
    expect(out).toBe('{"ok":true}');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://10.0.0.5:11434/v1/chat/completions');
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers.Authorization).toBeUndefined(); // no key configured
    const body = JSON.parse(init.body as string);
    expect(body.model).toBe('test-model');
    expect(body.max_tokens).toBe(1024);
    expect(body.response_format).toEqual({ type: 'json_object' });
  });

  it('sends the Authorization header when a key is set', async () => {
    const fetchMock = mockFetchOnce(async () =>
      jsonResponse({ choices: [{ message: { content: 'x' } }] }),
    );
    await callOpenAI({ ...baseSettings, apiKey: 'secret123' }, [{ role: 'user', content: 'hi' }]);
    const headers = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1]
      .headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer secret123');
  });

  it('sends reasoning_effort only when set (the per-assessment reasoning knob flows here)', async () => {
    const fetchMock = mockFetchOnce(async () =>
      jsonResponse({ choices: [{ message: { content: 'x' } }] }),
    );
    await callOpenAI({ ...baseSettings, reasoningEffort: 'low' }, [{ role: 'user', content: 'hi' }]);
    const body = JSON.parse(
      (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string,
    );
    expect(body.reasoning_effort).toBe('low');

    const fetchMock2 = mockFetchOnce(async () =>
      jsonResponse({ choices: [{ message: { content: 'x' } }] }),
    );
    await callOpenAI(baseSettings, [{ role: 'user', content: 'hi' }]);
    const body2 = JSON.parse(
      (fetchMock2.mock.calls[0] as unknown as [string, RequestInit])[1].body as string,
    );
    expect(body2.reasoning_effort).toBeUndefined();
  });

  it('retries without /v1 on 404', async () => {
    let calls = 0;
    mockFetchOnce(async (url) => {
      calls++;
      if (url.endsWith('/v1/chat/completions')) return jsonResponse({ error: 'nf' }, 404);
      return jsonResponse({ choices: [{ message: { content: 'fallback-ok' } }] });
    });
    const out = await callOpenAI(baseSettings, [{ role: 'user', content: 'hi' }]);
    expect(out).toBe('fallback-ok');
    expect(calls).toBe(2);
  });

  it('maps HTTP errors to LlmError(kind=http)', async () => {
    mockFetchOnce(async () => jsonResponse({ error: 'boom' }, 500));
    await expect(callOpenAI(baseSettings, [{ role: 'user', content: 'hi' }])).rejects.toMatchObject({
      kind: 'http',
    });
  });

  it('maps connection failures to LlmError(kind=unreachable)', async () => {
    mockFetchOnce(async () => {
      throw new TypeError('fetch failed');
    });
    await expect(callOpenAI(baseSettings, [{ role: 'user', content: 'hi' }])).rejects.toMatchObject({
      kind: 'unreachable',
    });
  });

  it('maps timeouts to LlmError(kind=timeout)', async () => {
    mockFetchOnce(async (_url, init) => {
      // Simulate an aborted request (what AbortSignal.timeout produces).
      const err = new Error('This operation was aborted');
      err.name = 'TimeoutError';
      throw err;
    });
    await expect(callOpenAI(baseSettings, [{ role: 'user', content: 'hi' }])).rejects.toMatchObject({
      kind: 'timeout',
    });
  });
});

describe('callAnthropic', () => {
  it('posts to /v1/messages with anthropic headers', async () => {
    const fetchMock = mockFetchOnce(async () =>
      jsonResponse({ content: [{ type: 'text', text: '{"ok":1}' }] }),
    );
    const out = await callAnthropic(
      { ...baseSettings, provider: 'anthropic', apiKey: 'k' },
      [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'hi' },
      ],
    );
    expect(out).toBe('{"ok":1}');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://10.0.0.5:11434/v1/messages');
    const headers = init.headers as Record<string, string>;
    expect(headers['x-api-key']).toBe('k');
    expect(headers['anthropic-version']).toBe('2023-06-01');
    const body = JSON.parse(init.body as string);
    expect(body.system).toBe('sys');
    expect(body.messages).toEqual([{ role: 'user', content: 'hi' }]);
    expect(body.max_tokens).toBe(1024);
  });
});

describe('stub fixtures', () => {
  it('all three difficulties validate against the strict question schema', () => {
    for (const d of ['Easy', 'Medium', 'Hard'] as const) {
      const raw = stubQuestion(d);
      const parsed = generatedQuestionSchema.parse(raw);
      expect(parsed.difficulty).toBe(d);
      expect(parsed.visible_test_cases.length).toBeGreaterThanOrEqual(1);
      expect(parsed.hidden_test_cases.length).toBeGreaterThanOrEqual(5);
      expect(parsed.reference_solution).toContain('int main');
      // clean problems carry an intended approach (approach hints derive from it)
      expect(parsed.intended_approach.length).toBeGreaterThan(10);
    }
  });

  it('Easy fixture: edge-category hidden tests + a usable intended approach', () => {
    const raw = stubQuestion('Easy');
    expect(raw.hidden_test_cases.some((t) => t.category === 'boundary')).toBe(true);
    expect(raw.hidden_test_cases.some((t) => t.category === 'large')).toBe(true);
    expect(raw.intended_approach).toContain('greater than zero');
  });

  it('debugging fixtures carry a buggy starter + explanations; coding fixtures are clean', () => {
    for (const d of ['Easy', 'Medium', 'Hard'] as const) {
      const dbg = stubQuestion(d, 'debugging');
      expect(dbg.buggy_starter_code).toContain('int main');
      expect(dbg.bug_explanations!.length).toBeGreaterThan(0);
      expect(dbg.problem_statement).toMatch(/starter code is buggy/i);
      // still validates against the schema (buggy fields are optional there)
      const parsed = generatedQuestionSchema.parse(dbg);
      expect(parsed.buggy_starter_code).toBeDefined();
      expect(parsed.reference_solution).toContain('int main');

      const cod = stubQuestion(d, 'coding');
      expect(cod.buggy_starter_code).toBeUndefined();
      expect(cod.bug_explanations).toBeUndefined();
      expect(cod.problem_statement).not.toMatch(/starter code is buggy/i);
      // the two types share the same base problem
      expect(cod.title).toBe(dbg.title);
      expect(cod.reference_solution).toBe(dbg.reference_solution);
    }
  });
});