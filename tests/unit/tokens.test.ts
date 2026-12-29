import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  estimateTokens,
  estimateMessages,
  digestMessages,
  fitMessages,
} from '../../server/tokens/context.js';
import { budgetedChat } from '../../server/tokens/index.js';
import { OPERATION_BUDGETS } from '../../server/tokens/config.js';
import type { LlmSettings } from '../../shared/types.js';
import type { ChatMessage } from '../../server/llm/providers.js';

const settings: LlmSettings = {
  provider: 'openai',
  host: '127.0.0.1',
  port: '9',
  baseUrl: '',
  model: 'fake-model',
  apiKey: '',
  timeoutMs: 5000,
  maxTokens: 32768,
  temperature: 0.5,
  reasoningEffort: '',
};

function chatResponse(
  content: string,
  finishReason = 'stop',
  usage?: { prompt_tokens?: number; completion_tokens?: number },
) {
  return {
    choices: [{ message: { content }, finish_reason: finishReason }],
    ...(usage ? { usage } : {}),
  };
}

function mockFetch(body: Record<string, unknown>) {
  const fn = vi.fn(
    async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
  );
  vi.stubGlobal('fetch', fn);
  return fn;
}

function sentBody(fn: ReturnType<typeof mockFetch>): Record<string, unknown> {
  const init = fn.mock.calls[0]?.[1];
  return JSON.parse(String(init?.body)) as Record<string, unknown>;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('token estimation', () => {
  it('estimates ~chars/3.6 per text', () => {
    expect(estimateTokens('a'.repeat(360))).toBe(100);
  });
  it('adds the per-message framing overhead', () => {
    const msgs: ChatMessage[] = [
      { role: 'user', content: 'a'.repeat(36) },
      { role: 'assistant', content: 'b'.repeat(36) },
    ];
    // (10 + 4) + (10 + 4) = 28
    expect(estimateMessages(msgs)).toBe(28);
  });
});

describe('fitMessages — context overflow', () => {
  it('leaves messages untouched when already under budget', () => {
    const msgs: ChatMessage[] = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'small' },
    ];
    const r = fitMessages(msgs, {
      inputBudget: 9000,
      safetyMargin: 256,
      pinnedIndices: [0, 1],
      maxHistoryMessages: 20,
    });
    expect(r.reduced).toBe(false);
    expect(r.messages).toEqual(msgs);
  });

  it('never removes pinned messages, keeps recent history, summarises the older tail', () => {
    const pad = 'x'.repeat(2000);
    const msgs: ChatMessage[] = [
      { role: 'system', content: 'sys' }, // 0 pinned
      { role: 'user', content: 'problem' }, // 1 pinned (problem statement)
      { role: 'user', content: `OLD1_${pad}` }, // 2 older history
      { role: 'user', content: `OLD2_${pad}` }, // 3 older history
      { role: 'user', content: `RECENT1_${pad}` }, // 4 recent history
      { role: 'user', content: `RECENT2_${pad}` }, // 5 recent history
      { role: 'user', content: 'current' }, // 6 pinned (current message + code)
    ];
    const r = fitMessages(msgs, {
      inputBudget: 1500,
      safetyMargin: 0,
      pinnedIndices: [0, 1, 6],
      maxHistoryMessages: 2,
    });

    // Pinned content survives.
    expect(r.messages.some((m) => m.content === 'sys')).toBe(true);
    expect(r.messages.some((m) => m.content === 'problem')).toBe(true);
    expect(r.messages.some((m) => m.content === 'current')).toBe(true);
    // Latest history kept verbatim.
    expect(r.messages.some((m) => m.content.startsWith('RECENT1_'))).toBe(true);
    expect(r.messages.some((m) => m.content.startsWith('RECENT2_'))).toBe(true);
    // Older history summarised (present in a digest), NOT verbatim and NOT deleted.
    expect(r.summarised).toBe(true);
    expect(r.messages.some((m) => m.content.startsWith('OLD1_'))).toBe(false);
    expect(r.messages.some((m) => m.content.includes('Summary of 2 earlier'))).toBe(true);
    expect(r.messages.some((m) => m.content.includes('OLD1_'))).toBe(true); // preserved inside digest
    // The result fits the budget.
    expect(estimateMessages(r.messages)).toBeLessThanOrEqual(1500);
  });

  it('flags couldNotFit when only pinned content remains and it still exceeds budget', () => {
    const msgs: ChatMessage[] = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'x'.repeat(4000) },
    ];
    const r = fitMessages(msgs, {
      inputBudget: 100,
      safetyMargin: 0,
      pinnedIndices: [0, 1],
      maxHistoryMessages: 20,
    });
    expect(r.couldNotFit).toBe(true);
    expect(r.reduced).toBe(false); // nothing reducible
  });
});

describe('digestMessages — preserves code & error signals', () => {
  it('keeps a code-block marker and error notes instead of dropping them', () => {
    const msgs: ChatMessage[] = [
      {
        role: 'user',
        content:
          'I get this error: vector index out of bounds\n```cpp\nfor (int i = 0; i <= v.size(); i++) {}\n```',
      },
    ];
    const d = digestMessages(msgs);
    expect(d).toContain('code block');
    expect(d).toMatch(/error/i);
  });
});

describe('budgetedChat', () => {
  it('sends max_tokens = min(operation output budget, settings.maxTokens)', async () => {
    const fn = mockFetch(chatResponse('hi'));
    await budgetedChat({
      operation: 'aiAssistant',
      settings,
      messages: [{ role: 'user', content: 'hello' }],
      jsonMode: false,
      pinnedIndices: [0],
    });
    // assistant output budget 2500, settings.maxTokens 32768 -> 2500
    expect(sentBody(fn).max_tokens).toBe(OPERATION_BUDGETS.aiAssistant.outputTokens);
  });

  it('caps question generation at the tight output budget (large tests are generator-backed)', async () => {
    const fn = mockFetch(chatResponse('hi'));
    await budgetedChat({
      operation: 'questionGeneration',
      settings,
      messages: [{ role: 'user', content: 'gen' }],
      jsonMode: true,
      pinnedIndices: [0],
    });
    // operation budget 8192, settings.maxTokens 32768 -> 8192, never 32768
    expect(sentBody(fn).max_tokens).toBe(OPERATION_BUDGETS.questionGeneration.outputTokens);
    expect(OPERATION_BUDGETS.questionGeneration.outputTokens).toBe(8_192);
  });

  it('sends max_tokens = min(outputTokensOverride, settings.maxTokens) when overridden', async () => {
    // this is the seam the per-assessment aiMaxOutputTokens setting flows through
    const fn = mockFetch(chatResponse('hi'));
    await budgetedChat({
      operation: 'aiAssistant',
      settings,
      messages: [{ role: 'user', content: 'hello' }],
      jsonMode: false,
      pinnedIndices: [0],
      outputTokensOverride: 512,
    });
    expect(sentBody(fn).max_tokens).toBe(512);

    // the override is still capped by the user's global max-tokens setting
    const fn2 = mockFetch(chatResponse('hi'));
    await budgetedChat({
      operation: 'aiAssistant',
      settings: { ...settings, maxTokens: 256 },
      messages: [{ role: 'user', content: 'hello' }],
      jsonMode: false,
      pinnedIndices: [0],
      outputTokensOverride: 512,
    });
    expect(sentBody(fn2).max_tokens).toBe(256);
  });

  it('records actual usage when the server reports it', async () => {
    mockFetch(chatResponse('hi', 'stop', { prompt_tokens: 123, completion_tokens: 45 }));
    const r = await budgetedChat({
      operation: 'aiAssistant',
      settings,
      messages: [{ role: 'user', content: 'hello' }],
      jsonMode: false,
      pinnedIndices: [0],
    });
    expect(r.usage.actualInputTokens).toBe(123);
    expect(r.usage.actualOutputTokens).toBe(45);
  });

  it('leaves actual usage null (estimated) when the server reports none', async () => {
    mockFetch(chatResponse('hi')); // no usage field
    const r = await budgetedChat({
      operation: 'aiAssistant',
      settings,
      messages: [{ role: 'user', content: 'hello' }],
      jsonMode: false,
      pinnedIndices: [0],
    });
    expect(r.usage.actualInputTokens).toBeNull();
    expect(r.usage.actualOutputTokens).toBeNull();
    expect(r.usage.estimatedInputTokens).toBeGreaterThan(0);
  });

  it('flags a response that hit the output ceiling (finish_reason=length)', async () => {
    mockFetch(chatResponse('{"partial":', 'length'));
    const r = await budgetedChat({
      operation: 'questionGeneration',
      settings,
      messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'gen' }],
      jsonMode: true,
      pinnedIndices: [0, 1],
    });
    expect(r.truncated).toBe(true);
  });

  it('does not flag a normal stop as truncated', async () => {
    mockFetch(chatResponse('complete answer', 'stop'));
    const r = await budgetedChat({
      operation: 'aiAssistant',
      settings,
      messages: [{ role: 'user', content: 'hello' }],
      jsonMode: false,
      pinnedIndices: [0],
    });
    expect(r.truncated).toBe(false);
  });
});