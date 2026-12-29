import type { LlmSettings } from '../../shared/types.js';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export class LlmError extends Error {
  constructor(
    message: string,
    readonly kind: 'unreachable' | 'http' | 'timeout' | 'parse' | 'config' | 'budget' | 'cancelled',
  ) {
    super(message);
    this.name = 'LlmError';
  }
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** Token usage as reported by the server (null fields = not reported). */
export interface LlmUsage {
  inputTokens: number | null;
  outputTokens: number | null;
}

/** Full result of a provider call: text plus usage / finish metadata. */
export interface LlmResult {
  text: string;
  usage: LlmUsage | null;
  finishReason: string | null;
  /** True when the server stopped due to the output token limit. */
  truncated: boolean;
}

export function resolveBaseUrl(settings: LlmSettings, dialect: 'openai' | 'anthropic'): string {
  if (settings.baseUrl.trim()) return settings.baseUrl.trim().replace(/\/+$/, '');
  const host = settings.host.trim() || '127.0.0.1';
  const port = settings.port.trim();
  if (!port) {
    throw new LlmError(
      'No LLM server configured. Set host and port in Settings (or LLM_BASE_URL), or switch the provider to "stub".',
      'config',
    );
  }
  const base = `http://${host.includes(':') ? `[${host}]` : host}:${port}`;
  // OpenAI-compatible servers conventionally expose /v1/chat/completions;
  // Anthropic-style servers expose /v1/messages at the root.
  return dialect === 'openai' ? `${base}/v1` : base;
}

/** IPs that are never a legitimate LLM host: unspecified, link-local /
 *  cloud-metadata (169.254.0.0/16, fe80::/10), multicast, reserved, 0.0.0.0/8.
 *  Loopback, RFC1918 private, and CGNAT (100.64/10, e.g. Tailscale) stay allowed
 *  — a local LLM on localhost / LAN / tailnet is the primary use case. */
function isBlockedLlmIp(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || (a === 169 && b === 254) || a >= 224;
  }
  if (isIP(ip) === 6) {
    const l = ip.toLowerCase();
    return l === '::' || /^fe[89ab]/i.test(l);
  }
  return false;
}

/** SSRF guard: reject non-HTTP(S) schemes and hosts resolving to link-local /
 *  cloud-metadata / reserved addresses. Localhost / LAN / tailnet stay allowed. */
export async function assertLlmUrlSafe(url: string): Promise<void> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new LlmError(`Invalid LLM URL: ${url}`, 'config');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new LlmError(`Refusing LLM URL with scheme "${u.protocol}" — only http/https are allowed (SSRF guard).`, 'config');
  }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  let ips: string[] = [];
  if (isIP(host)) {
    ips = [host];
  } else {
    try {
      ips = (await lookup(host, { all: true })).map((r) => r.address);
    } catch {
      return; // unresolvable — let fetch surface the DNS error
    }
  }
  for (const ip of ips) {
    if (isBlockedLlmIp(ip)) {
      throw new LlmError(
        `Refusing LLM host "${host}" (${ip}): link-local / cloud-metadata / reserved address (SSRF guard). localhost, private/LAN and tailnet addresses are allowed.`,
        'config',
      );
    }
  }
}

async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  settings: LlmSettings,
  signal?: AbortSignal,
): Promise<{ status: number; text: string }> {
  await assertLlmUrlSafe(url);
  // Combine the per-request timeout with an optional external cancel signal so
  // a user-initiated cancel aborts the in-flight fetch immediately.
  const timeout = AbortSignal.timeout(settings.timeoutMs);
  const combined = signal ? AbortSignal.any([timeout, signal]) : timeout;
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: combined,
    });
  } catch (e) {
    const err = e as Error;
    if (signal?.aborted) {
      throw new LlmError('LLM request cancelled.', 'cancelled');
    }
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      throw new LlmError(`LLM request timed out after ${settings.timeoutMs}ms at ${url}`, 'timeout');
    }
    throw new LlmError(
      `Could not reach the LLM server at ${url} (${err.message}). Check that the server is running and the host/port are correct.`,
      'unreachable',
    );
  }
  const text = await res.text();
  return { status: res.status, text };
}

async function getJson(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<{ status: number; text: string }> {
  await assertLlmUrlSafe(url);
  let res: Response;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    const err = e as Error;
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      throw new LlmError(`Request timed out after ${timeoutMs}ms at ${url}`, 'timeout');
    }
    throw new LlmError(`Could not reach the LLM server at ${url} (${err.message}).`, 'unreachable');
  }
  return { status: res.status, text: await res.text() };
}

/**
 * List the models the configured server exposes.
 * OpenAI-compatible: GET {base}/models → { data: [{ id }] } (Ollama-native
 * { models: [{ name }] } tolerated). Anthropic-compatible: GET {base}/v1/models.
 */
export async function listModels(settings: LlmSettings): Promise<string[]> {
  const dialect = settings.provider === 'anthropic' ? 'anthropic' : 'openai';
  const headers: Record<string, string> = {};
  if (dialect === 'anthropic') {
    headers['anthropic-version'] = '2023-06-01';
    if (settings.apiKey.trim()) headers['x-api-key'] = settings.apiKey.trim();
  } else if (settings.apiKey.trim()) {
    headers.Authorization = `Bearer ${settings.apiKey.trim()}`;
  }
  const base = resolveBaseUrl(settings, dialect);
  const url = dialect === 'openai' ? `${base}/models` : `${base}/v1/models`;

  let { status, text } = await getJson(url, headers, settings.timeoutMs);
  // Some servers expose the endpoint without the /v1 prefix — retry once on 404.
  if (status === 404 && dialect === 'openai' && base.endsWith('/v1')) {
    ({ status, text } = await getJson(`${base.slice(0, -3)}/models`, headers, settings.timeoutMs));
  }
  if (status < 200 || status >= 300) {
    throw new LlmError(`Model list request failed — HTTP ${status}: ${text.slice(0, 200)}`, 'http');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new LlmError('Model list response was not JSON.', 'parse');
  }
  const data = (parsed as { data?: unknown[] }).data;
  if (Array.isArray(data)) {
    return data
      .map((m) => (typeof m === 'string' ? m : String((m as { id?: unknown })?.id ?? '')))
      .filter(Boolean);
  }
  const models = (parsed as { models?: unknown[] }).models;
  if (Array.isArray(models)) {
    return models.map((m) => String((m as { name?: unknown })?.name ?? '')).filter(Boolean);
  }
  throw new LlmError('Unrecognized model-list response shape.', 'parse');
}

/** Tolerant extraction of a JSON object from a model response (fences, prose, etc.). */
export function extractJson(text: string): string {
  const trimmed = text.trim();
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fence ? fence[1].trim() : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) {
    throw new LlmError('Model response contained no JSON object.', 'parse');
  }
  return candidate.slice(start, end + 1);
}

/**
 * Remove inline reasoning/thinking blocks that some OpenAI-compatible servers
 * emit inside `content` (DeepSeek and Qwen use <think>...</think>). radiance
 * returns reasoning in a separate `reasoning_content` field that we never read,
 * so this is a no-op there — it is insurance for other servers so hidden
 * thinking never reaches the candidate.
 */
export function stripInlineReasoning(text: string): string {
  return text.replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '');
}

// ---------------------------------------------------------------------------
// OpenAI-compatible: POST {base}/chat/completions
// ---------------------------------------------------------------------------

export async function callOpenAIRich(
  settings: LlmSettings,
  messages: ChatMessage[],
  jsonMode = true,
  signal?: AbortSignal,
): Promise<LlmResult> {
  const base = resolveBaseUrl(settings, 'openai');
  const headers: Record<string, string> = {};
  if (settings.apiKey.trim()) headers.Authorization = `Bearer ${settings.apiKey.trim()}`;

  const body: Record<string, unknown> = {
    model: settings.model.trim() || 'default',
    messages,
    temperature: settings.temperature,
    max_tokens: settings.maxTokens,
    // Repetition penalties: reasoning-capable models occasionally fall into
    // degenerate loops (98KB of repeated words) that corrupt the JSON output.
    frequency_penalty: 0.3,
    presence_penalty: 0.2,
  };
  // JSON mode is for question generation only; the assistant and its guard
  // need plain text (forcing JSON here corrupts both replies and verdicts).
  if (jsonMode) body.response_format = { type: 'json_object' };
  if (settings.reasoningEffort.trim()) body.reasoning_effort = settings.reasoningEffort.trim();

  let { status, text } = await postJson(`${base}/chat/completions`, headers, body, settings, signal);

  // Some servers expose the endpoint without the /v1 prefix — retry once on 404.
  if (status === 404 && base.endsWith('/v1')) {
    const alt = base.slice(0, -3);
    ({ status, text } = await postJson(`${alt}/chat/completions`, headers, body, settings, signal));
  }

  if (status < 200 || status >= 300) {
    throw new LlmError(`LLM server returned HTTP ${status}: ${text.slice(0, 300)}`, 'http');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new LlmError(`LLM server returned non-JSON response: ${text.slice(0, 200)}`, 'parse');
  }
  const choice = (parsed as { choices?: { message?: { content?: unknown }; finish_reason?: string }[] }).choices?.[0];
  const content = choice?.message?.content;
  const rawContent =
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content
            .map((p) => (typeof p === 'string' ? p : (p as { text?: string })?.text ?? ''))
            .join('')
        : '';
  // Some servers inline the model's hidden reasoning into content as
  // <think>...</think> blocks; strip it so it never reaches the candidate.
  const contentText = stripInlineReasoning(rawContent);
  if (!contentText) {
    // Reasoning models can burn the whole budget on hidden reasoning tokens and
    // return empty content — give an actionable error instead of a parse failure.
    const fr = choice?.finish_reason;
    const reasoningTokens = (
      parsed as { usage?: { completion_tokens_details?: { reasoning_tokens?: number } } }
    ).usage?.completion_tokens_details?.reasoning_tokens;
    if (fr === 'length' || (reasoningTokens != null && reasoningTokens > 0)) {
      const rt = reasoningTokens != null ? `, reasoning_tokens=${reasoningTokens}` : '';
      // State the EFFECTIVE ceiling: it is min(per-operation output budget,
      // Settings max tokens), so raising the Settings value alone never helps.
      throw new LlmError(
        `The model spent its entire token budget on reasoning (finish_reason=${fr ?? 'unknown'}, ` +
          `max_tokens=${settings.maxTokens}${rt}) and produced no answer. The effective ceiling is ` +
          'min(the per-operation output budget, Settings "Max generation tokens") — raising that ' +
          'setting cannot exceed the operation budget in server/tokens/config.ts. Set "Reasoning ' +
          'effort" to none (disables thinking on reasoning-capable servers); question generation ' +
          'pins reasoning off unless you configure a level.',
        'budget',
      );
    }
    throw new LlmError('LLM response had no message content (choices[0].message.content missing).', 'parse');
  }
  const usageRaw = (parsed as { usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } }).usage;
  const usage: LlmUsage | null = usageRaw
    ? {
        inputTokens: typeof usageRaw.prompt_tokens === 'number' ? usageRaw.prompt_tokens : null,
        outputTokens: typeof usageRaw.completion_tokens === 'number' ? usageRaw.completion_tokens : null,
      }
    : null;
  const finishReason = choice?.finish_reason ?? null;
  return { text: contentText, usage, finishReason, truncated: finishReason === 'length' };
}

/** Text-only convenience wrapper for callers that don't need usage metadata. */
export async function callOpenAI(
  settings: LlmSettings,
  messages: ChatMessage[],
  jsonMode = true,
): Promise<string> {
  return (await callOpenAIRich(settings, messages, jsonMode)).text;
}

// ---------------------------------------------------------------------------
// Anthropic-compatible: POST {base}/v1/messages
// ---------------------------------------------------------------------------

export async function callAnthropicRich(
  settings: LlmSettings,
  messages: ChatMessage[],
  _jsonMode = true, // accepted for signature symmetry; Anthropic has no response_format
  signal?: AbortSignal,
): Promise<LlmResult> {
  const base = resolveBaseUrl(settings, 'anthropic');
  const headers: Record<string, string> = {
    'anthropic-version': '2023-06-01',
  };
  if (settings.apiKey.trim()) headers['x-api-key'] = settings.apiKey.trim();

  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const conv = messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role, content: m.content }));

  const body: Record<string, unknown> = {
    model: settings.model.trim() || 'default',
    max_tokens: settings.maxTokens,
    messages: conv,
    temperature: settings.temperature,
  };
  if (system) body.system = system;

  const url = base.endsWith('/v1') ? `${base}/messages` : `${base}/v1/messages`;
  const { status, text } = await postJson(url, headers, body, settings, signal);
  if (status < 200 || status >= 300) {
    throw new LlmError(`LLM server returned HTTP ${status}: ${text.slice(0, 300)}`, 'http');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new LlmError(`LLM server returned non-JSON response: ${text.slice(0, 200)}`, 'parse');
  }
  const content = (parsed as { content?: { type?: string; text?: string }[] }).content;
  if (!Array.isArray(content)) {
    throw new LlmError('Anthropic-style response had no content array.', 'parse');
  }
  const usageRaw = (parsed as { usage?: { input_tokens?: unknown; output_tokens?: unknown } }).usage;
  const usage: LlmUsage | null = usageRaw
    ? {
        inputTokens: typeof usageRaw.input_tokens === 'number' ? usageRaw.input_tokens : null,
        outputTokens: typeof usageRaw.output_tokens === 'number' ? usageRaw.output_tokens : null,
      }
    : null;
  const stopReason = (parsed as { stop_reason?: string }).stop_reason ?? null;
  return {
    text: content.map((p) => p.text ?? '').join(''),
    usage,
    finishReason: stopReason,
    truncated: stopReason === 'max_tokens',
  };
}

/** Text-only convenience wrapper for callers that don't need usage metadata. */
export async function callAnthropic(
  settings: LlmSettings,
  messages: ChatMessage[],
  _jsonMode = true,
): Promise<string> {
  return (await callAnthropicRich(settings, messages, _jsonMode)).text;
}