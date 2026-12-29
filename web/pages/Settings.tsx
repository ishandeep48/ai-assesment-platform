import { useEffect, useState } from 'react';
import { api, type SettingsView, type SandboxStatusView } from '../api';
import { ConfirmDialog, ErrorNote } from '../App';
import { useAuth } from '../auth';

interface LlmForm {
  provider: 'openai' | 'anthropic' | 'stub';
  host: string;
  port: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  keyTouched: boolean;
  timeoutMs: number;
  maxTokens: number;
  temperature: number;
  reasoningEffort: string;
}

/** Preset reasoning levels for the ideation dropdown; Custom… covers the rest.
 *  Exactly the levels reasoning-capable servers accept (probed on Qwen4:
 *  none/minimal/low/high/xhigh — there is no "medium"). */
const REASONING_PRESETS = ['none', 'minimal', 'low', 'high', 'xhigh'];

export default function Settings() {
  const { user } = useAuth();
  const [settings, setSettings] = useState<SettingsView | null>(null);
  const [sandbox, setSandbox] = useState<SandboxStatusView | null>(null);
  const [form, setForm] = useState<LlmForm | null>(null);
  const [hintPenalty, setHintPenalty] = useState(5);
  const [defaultAi, setDefaultAi] = useState(false);
  const [defaultAiMode, setDefaultAiMode] = useState<'reference' | 'collaborative'>('collaborative');
  const [defaultReveal, setDefaultReveal] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [testing, setTesting] = useState(false);
  const [reprobing, setReprobing] = useState(false);
  const [detectedModels, setDetectedModels] = useState<string[]>([]);
  const [detecting, setDetecting] = useState(false);
  const [detectError, setDetectError] = useState<string | null>(null);
  // True while the ideation reasoning field holds a free-form level (Custom…).
  const [customReasoning, setCustomReasoning] = useState(false);
  const [customModel, setCustomModel] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [clearOpen, setClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [cleared, setCleared] = useState<number | null>(null);

  useEffect(() => {
    api
      .getSettings()
      .then((s) => {
        setSettings(s);
        setForm({
          provider: s.llm.provider,
          host: s.llm.host,
          port: s.llm.port,
          baseUrl: s.llm.baseUrl,
          model: s.llm.model,
          apiKey: '',
          keyTouched: false,
          timeoutMs: s.llm.timeoutMs,
          maxTokens: s.llm.maxTokens,
          temperature: s.llm.temperature,
          reasoningEffort: s.llm.reasoningEffort,
        });
        setCustomReasoning(
          s.llm.reasoningEffort !== '' &&
            !(REASONING_PRESETS as readonly string[]).includes(s.llm.reasoningEffort),
        );
        setHintPenalty(s.app.hintPenaltyEach);
        setDefaultAi(s.app.defaultAiAssistance);
        setDefaultAiMode(s.app.defaultAiAssistanceMode);
        setDefaultReveal(s.app.defaultRevealHiddenAfter);
      })
      .catch(setError);
    api.sandboxStatus().then(setSandbox).catch(() => setSandbox(null));
  }, []);

  // Populate the model dropdown once settings load. This is a separate effect
  // (keyed on `settings`) rather than a call inside the load .then() above:
  // the first render returns early before `detectModels` is declared, so
  // referencing it from that callback throws a TDZ ReferenceError. Running it
  // here means it only fires in a render where settings/form are set and every
  // helper below is initialised.
  useEffect(() => {
    if (
      settings &&
      settings.llm.provider !== 'stub' &&
      (settings.llm.host || settings.llm.baseUrl)
    ) {
      void detectModels(true);
    }
  }, [settings]);

  if (!settings || !form) {
    return (
      <div>
        <ErrorNote error={error} />
        {!error && <div className="card muted">Loading settings…</div>}
      </div>
    );
  }

  const set = <K extends keyof LlmForm>(key: K, value: LlmForm[K]) => {
    setForm((f) => (f ? { ...f, [key]: value } : f));
    setSaved(false);
  };

  const llmBody = () => ({
    provider: form.provider,
    host: form.host,
    port: form.port,
    baseUrl: form.baseUrl,
    model: form.model,
    ...(form.keyTouched ? { apiKey: form.apiKey } : {}),
    timeoutMs: form.timeoutMs,
    maxTokens: form.maxTokens,
    temperature: form.temperature,
    reasoningEffort: form.reasoningEffort,
  });

  const detectModels = async (silent = false) => {
    setDetecting(true);
    if (!silent) setDetectError(null);
    try {
      const r = await api.detectModels(silent ? undefined : llmBody());
      setDetectedModels(r.models);
      if (!silent) {
        setDetectError(
          r.models.length === 0 ? 'Server reachable, but it reported no models.' : null,
        );
      }
    } catch (e) {
      setDetectedModels([]);
      if (!silent) {
        setDetectError((e as { message?: string }).message ?? String(e));
      }
    } finally {
      setDetecting(false);
    }
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const s = await api.putSettings({
        llm: llmBody(),
        app: {
          hintPenaltyEach: hintPenalty,
          defaultAiAssistance: defaultAi,
          defaultAiAssistanceMode: defaultAiMode,
          defaultRevealHiddenAfter: defaultReveal,
        },
      });
      setSettings(s);
      setSaved(true);
    } catch (e) {
      setError(e);
    } finally {
      setSaving(false);
    }
  };

  const testConnection = async () => {
    setTesting(true);
    setTestResult(null);
    setError(null);
    try {
      const r = await api.testConnection(llmBody());
      setTestResult({
        ok: r.ok,
        text: r.ok
          ? `Connected in ${r.latencyMs}ms — response: ${r.detail}`
          : `${r.error ?? 'Connection failed'}${r.kind ? ` (${r.kind})` : ''}`,
      });
    } catch (e) {
      const err = e as { message?: string };
      setTestResult({ ok: false, text: err.message ?? String(e) });
    } finally {
      setTesting(false);
    }
  };

  const reprobe = async () => {
    setReprobing(true);
    setError(null);
    try {
      setSandbox(await api.reprobeSandbox());
    } catch (e) {
      setError(e);
    } finally {
      setReprobing(false);
    }
  };

  return (
    <div>
      <h1 className="page-title">Settings</h1>
      <p className="page-sub">
        Per-account configuration — your LLM endpoint, key and defaults. The key stays on this
        server and is masked in API responses (the browser only sees whether one is set).
      </p>

      <ErrorNote error={error} />
      {saved && (
        <div className="banner banner-info" role="status">
          <div className="banner-body">Settings saved.</div>
        </div>
      )}

      <div className="settings-grid">
        {/* LLM column */}
        <div className="card">
          <div className="section-title" style={{ marginTop: 0 }}>
            LLM server (question generation)
          </div>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="provider">Provider dialect</label>
              <select
                id="provider"
                className="select"
                value={form.provider}
                onChange={(e) => set('provider', e.target.value as LlmForm['provider'])}
              >
                <option value="stub">Stub — offline deterministic fixtures (no server)</option>
                <option value="openai">OpenAI-compatible (/chat/completions)</option>
                <option value="anthropic">Anthropic-compatible (/v1/messages)</option>
              </select>
              <span className="hint">
                Works with Ollama, LM Studio, llama.cpp-server, vLLM, OpenRouter, or any
                OpenAI/Anthropic-compatible endpoint you host.
              </span>
            </div>

            {form.provider !== 'stub' && (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 12 }}>
                  <div className="field">
                    <label htmlFor="host">Server host (IP or name)</label>
                    <input
                      id="host"
                      className="input mono"
                      placeholder="e.g. 127.0.0.1 or 192.168.1.50"
                      value={form.host}
                      onChange={(e) => set('host', e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="port">Port</label>
                    <input
                      id="port"
                      className="input mono"
                      placeholder="e.g. 11434"
                      value={form.port}
                      onChange={(e) => set('port', e.target.value)}
                    />
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="baseUrl">Base URL override (optional)</label>
                  <input
                    id="baseUrl"
                    className="input mono"
                    placeholder="http://host:port — takes precedence over host/port"
                    value={form.baseUrl}
                    onChange={(e) => set('baseUrl', e.target.value)}
                  />
                  <span className="hint">
                    OpenAI dialect appends /v1/chat/completions (or /chat/completions); Anthropic
                    dialect appends /v1/messages.
                  </span>
                </div>
                <div className="field">
                  <label htmlFor="model">Model ID</label>
                  {detectedModels.length > 0 && !customModel ? (
                    <select
                      id="model"
                      className="select"
                      value={
                        !form.model
                          ? ''
                          : detectedModels.includes(form.model)
                            ? form.model
                            : `__current:${form.model}`
                      }
                      onChange={(e) => {
                        const v = e.target.value;
                        if (v === '__custom__') {
                          setCustomModel(true);
                          return;
                        }
                        set(
                          'model',
                          v.startsWith('__current:') ? v.slice('__current:'.length) : v,
                        );
                      }}
                    >
                      <option value="">(choose a model)</option>
                      {form.model && !detectedModels.includes(form.model) && (
                        <option value={`__current:${form.model}`}>{form.model} (current)</option>
                      )}
                      {detectedModels.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                      <option value="__custom__">Custom model ID…</option>
                    </select>
                  ) : (
                    <input
                      id="model"
                      className="input mono"
                      placeholder="e.g. qwen2.5-coder:32b (leave empty for server default)"
                      value={form.model}
                      onChange={(e) => set('model', e.target.value)}
                    />
                  )}
                  <div
                    style={{
                      display: 'flex',
                      gap: 8,
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      marginTop: 6,
                    }}
                  >
                    <button
                      type="button"
                      className="btn btn-sm btn-secondary"
                      disabled={detecting}
                      onClick={() => detectModels(false)}
                    >
                      {detecting ? 'Detecting…' : 'Detect models'}
                    </button>
                    {customModel && detectedModels.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        onClick={() => setCustomModel(false)}
                      >
                        Back to list
                      </button>
                    )}
                    {detectError && (
                      <span className="pill pill-danger" role="status">
                        {detectError}
                      </span>
                    )}
                  </div>
                  <span className="hint">
                    Detected from your server (GET /models). You can also type a model ID manually.
                  </span>
                </div>
                <div className="field">
                  <label htmlFor="apiKey">API key {settings.llm.apiKeySet && '(currently set)'}</label>
                  <input
                    id="apiKey"
                    className="input mono"
                    type="password"
                    placeholder={settings.llm.apiKeySet ? '•••••••• (stored on server)' : 'optional'}
                    value={form.apiKey}
                    onChange={(e) => setForm((f) => (f ? { ...f, apiKey: e.target.value, keyTouched: true } : f))}
                  />
                  <span className="hint">Only needed if your server requires authentication.</span>
                </div>
              </>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div className="field">
                <label htmlFor="timeout">Request timeout (ms)</label>
                <input
                  id="timeout"
                  className="input"
                  type="number"
                  min={5000}
                  max={600000}
                  step={5000}
                  value={form.timeoutMs}
                  onChange={(e) => set('timeoutMs', parseInt(e.target.value, 10) || 0)}
                />
              </div>
              <div className="field">
                <label htmlFor="maxTokens">Max generation tokens</label>
                <input
                  id="maxTokens"
                  className="input"
                  type="number"
                  min={256}
                  max={64000}
                  step={256}
                  value={form.maxTokens}
                  onChange={(e) => set('maxTokens', parseInt(e.target.value, 10) || 0)}
                />
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div className="field">
                <label htmlFor="temperature">Temperature</label>
                <input
                  id="temperature"
                  className="input"
                  type="number"
                  min={0}
                  max={2}
                  step={0.1}
                  value={form.temperature}
                  onChange={(e) => set('temperature', parseFloat(e.target.value) || 0)}
                />
              </div>
              <div className="field">
                <label htmlFor="reasoning">Ideation reasoning effort</label>
                <select
                  id="reasoning"
                  className="select"
                  value={
                    customReasoning
                      ? 'custom'
                      : form.reasoningEffort && form.reasoningEffort !== 'none'
                        ? form.reasoningEffort
                        : 'none'
                  }
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === 'custom') {
                      setCustomReasoning(true);
                      // keep an existing free-form value, else start empty
                      set(
                        'reasoningEffort',
                        (REASONING_PRESETS as readonly string[]).includes(form.reasoningEffort) ||
                          form.reasoningEffort === ''
                          ? ''
                          : form.reasoningEffort,
                      );
                    } else {
                      setCustomReasoning(false);
                      set('reasoningEffort', v);
                    }
                  }}
                >
                  <option value="none">None (off)</option>
                  <option value="minimal">Minimal</option>
                  <option value="low">Low</option>
                  <option value="high">High</option>
                  <option value="xhigh">XHigh (extra high)</option>
                  <option value="custom">Custom…</option>
                </select>
                {customReasoning && (
                  <input
                    className="input"
                    placeholder="any reasoning_effort your server accepts"
                    value={form.reasoningEffort}
                    onChange={(e) => set('reasoningEffort', e.target.value)}
                  />
                )}
                <span className="hint">
                  Thinking level for the Stage-1 ideation call, sent as reasoning_effort. Stage-2
                  question generation always runs with reasoning off, so hidden thinking can never
                  starve the JSON output budget. “Custom…” takes any level your server supports.
                </span>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <button type="button" className="btn btn-primary" disabled={saving} onClick={save}>
                {saving ? 'Saving…' : 'Save settings'}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={testing}
                onClick={testConnection}
              >
                {testing ? 'Testing…' : 'Test connection'}
              </button>
              {testResult && (
                <span
                  className={`pill ${testResult.ok ? 'pill-ok' : 'pill-danger'}`}
                  role="status"
                  style={{ maxWidth: '100%', whiteSpace: 'normal' }}
                >
                  {testResult.text}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Sandbox + policy column */}
        <div>
          <div className="card" style={{ marginBottom: 16 }}>
            <div className="section-title" style={{ marginTop: 0 }}>
              Code execution sandbox
            </div>
            {sandbox?.tier === 'weak' && (
              <div className="banner banner-warn">
                <div className="banner-body">
                  <strong>Not securely sandboxed.</strong> The insecure tier is explicitly enabled
                  and runs your code with rlimits only — no filesystem or network isolation.
                </div>
              </div>
            )}
            {sandbox && sandbox.tier == null && (
              <div className="banner banner-danger">
                <div className="banner-body">
                  <strong>No sandbox backend available.</strong> {sandbox.lastError}
                </div>
              </div>
            )}
            {sandbox && (
              <>
                <div className="kv-row">
                  <span className="kv-key">Active backend</span>
                  <span className="mono">
                    {sandbox.active ?? 'none'} {sandbox.tier ? `(${sandbox.tier})` : ''}
                  </span>
                </div>
                <div className="kv-row">
                  <span className="kv-key">Docker probe</span>
                  <span className="muted" style={{ fontSize: 'var(--text-xs)' }}>
                    {sandbox.docker.detail}
                  </span>
                </div>
                <div className="kv-row">
                  <span className="kv-key">bubblewrap probe</span>
                  <span className="muted" style={{ fontSize: 'var(--text-xs)' }}>
                    {sandbox.bwrap.detail}
                  </span>
                </div>
                <p className="muted" style={{ fontSize: 'var(--text-xs)' }}>{sandbox.description}</p>
                {user?.role === 'admin' && (
                  <button
                    type="button"
                    className="btn btn-sm btn-secondary"
                    disabled={reprobing}
                    onClick={reprobe}
                  >
                    {reprobing ? 'Checking…' : 'Re-check backends'}
                  </button>
                )}
              </>
            )}
            <p className="muted" style={{ fontSize: 'var(--text-xs)', marginBottom: 0 }}>
              Full boundaries documented in docs/SECURITY.md; the active tier is also embedded in
              every exported report.
            </p>
          </div>

          <div className="card">
            <div className="section-title" style={{ marginTop: 0 }}>
              Scoring policy
            </div>
            <div className="field">
              <label htmlFor="hintPenalty">Points deducted per hint revealed</label>
              <input
                id="hintPenalty"
                className="input"
                type="number"
                min={0}
                max={50}
                value={hintPenalty}
                onChange={(e) => {
                  setHintPenalty(parseInt(e.target.value, 10) || 0);
                  setSaved(false);
                }}
              />
              <span className="hint">
                Applied at evaluation time and printed verbatim in the report's scoring section.
              </span>
            </div>
            <div style={{ marginTop: 12 }}>
              <button type="button" className="btn btn-primary" disabled={saving} onClick={save}>
                {saving ? 'Saving…' : 'Save scoring policy'}
              </button>
            </div>
          </div>

          <div className="card" style={{ marginTop: 16 }}>
            <div className="section-title" style={{ marginTop: 0 }}>
              New assessment defaults
            </div>
            <p className="hint" style={{ marginTop: 0 }}>
              Pre-selected on the New assessment page — you can still change them per assessment
              there.
            </p>
            <div className="toggle-row">
              <div>
                <div className="toggle-label">AI assistance</div>
                <div className="hint">Default state of the AI-assistance toggle.</div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={defaultAi}
                aria-label="Default AI assistance"
                className="switch"
                onClick={() => {
                  setDefaultAi(!defaultAi);
                  setSaved(false);
                }}
              />
            </div>
            <div className="field" style={{ marginTop: 12 }}>
              <label htmlFor="defaultAiMode">Default AI assistance mode</label>
              <select
                id="defaultAiMode"
                className="select"
                value={defaultAiMode}
                onChange={(e) => {
                  setDefaultAiMode(e.target.value as 'reference' | 'collaborative');
                  setSaved(false);
                }}
              >
                <option value="reference">Read-only reference (main)</option>
                <option value="collaborative">Collaborative (experimental)</option>
              </select>
              <span className="hint">
                Pre-selected on the New assessment page when AI assistance is on — editable there
                per assessment.
              </span>
            </div>
            <div className="toggle-row">
              <div>
                <div className="toggle-label">Educational reveal in report</div>
                <div className="hint">Default state of the educational-reveal toggle.</div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={defaultReveal}
                aria-label="Default educational reveal"
                className="switch"
                onClick={() => {
                  setDefaultReveal(!defaultReveal);
                  setSaved(false);
                }}
              />
            </div>
            <div style={{ marginTop: 12 }}>
              <button type="button" className="btn btn-primary" disabled={saving} onClick={save}>
                {saving ? 'Saving…' : 'Save defaults'}
              </button>
            </div>
          </div>

          <div className="card" style={{ marginTop: 16 }}>
            <div className="section-title" style={{ marginTop: 0 }}>
              Account data
            </div>
            <p className="hint" style={{ marginTop: 0 }}>
              Permanently deletes every assessment, generated question, test run, code snapshot,
              score, assistant chat, and event from local storage. Your LLM settings, scoring
              policy, and theme are kept.
            </p>
            <div style={{ marginTop: 12 }}>
              <button
                type="button"
                className="btn btn-danger"
                disabled={clearing}
                onClick={() => setClearOpen(true)}
              >
                {clearing ? 'Clearing…' : 'Clear account data'}
              </button>
            </div>
            {cleared !== null && (
              <div className="banner banner-ok" role="status" style={{ margin: '12px 0 0' }}>
                <div className="banner-body">
                  Account data cleared
                  {cleared > 0
                    ? ` — ${cleared} assessment${cleared === 1 ? '' : 's'} removed.`
                    : ' — nothing was stored.'}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={clearOpen}
        title="Clear account data?"
        body={
          <>
            This permanently deletes all assessments, questions, test runs, snapshots, scores,
            assistant chats, and events. LLM settings and theme are kept.{' '}
            <strong>This cannot be undone.</strong>
          </>
        }
        confirmLabel={clearing ? 'Clearing…' : 'Delete everything'}
        danger
        onConfirm={() => {
          if (clearing) return;
          setClearing(true);
          setError(null);
          api
            .clearAccountData()
            .then((r) => {
              setCleared(r.deleted);
              setClearOpen(false);
              // leftover from the retired sidebar — purge it with the rest
              localStorage.removeItem('dap-sidebar-collapsed');
            })
            .catch((e) => {
              setError(e);
              setClearOpen(false);
            })
            .finally(() => setClearing(false));
        }}
        onCancel={() => setClearOpen(false)}
      />
    </div>
  );
}