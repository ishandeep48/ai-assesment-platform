import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import Editor from '@monaco-editor/react';
import type { editor as monacoEditor } from 'monaco-editor';
import { dapMonacoTheme } from '../monaco-setup';
import {
  Play,
  RotateCcw,
  Send,
  X,
  Check,
  ChevronDown,
  ChevronRight,
  Lock,
  Clock,
  AlertTriangle,
  FileCode2,
  Sparkles,
  ShieldCheck,
  Copy,
  ArrowDownToLine,
} from 'lucide-react';
import { api, fmtTime, fmtTokens, type AssistantMessage } from '../api';
import type { AssessmentView, AssistantTokenUsage } from '@shared/types';
import { ConfirmDialog, ErrorNote, TestStrip } from '../App';
import { TYPE_LABEL, TYPE_PILL } from './Dashboard';

// ---------- lightweight, safe C++ highlighting for assistant code blocks ----------
// Rendered as React spans (no innerHTML), so assistant output can never inject markup.

const CXX_KEYWORDS = new Set([
  'alignas','alignof','and','asm','auto','bool','break','case','catch','char','char8_t','char16_t','char32_t',
  'class','const','constexpr','const_cast','continue','co_await','co_return','co_yield','decltype','default',
  'delete','do','double','dynamic_cast','else','enum','explicit','export','extern','float','for','friend','goto',
  'if','inline','int','long','mutable','namespace','new','noexcept','not','nullptr','operator','or','private',
  'protected','public','register','reinterpret_cast','requires','return','signed','sizeof','static','static_assert',
  'static_cast','struct','switch','template','this','throw','try','typedef','typeid','typename','union','unsigned',
  'using','virtual','void','volatile','while','xor',
  // Common standard-library types — colored like keywords so typical snippets
  // (full of string/vector/map/…) read as highlighted rather than plain.
  'std','string','vector','map','unordered_map','set','unordered_set','multiset','multimap','pair','tuple',
  'queue','priority_queue','stack','deque','list','array','bitset','size_t','ssize_t','stringstream',
  'istringstream','ostringstream','ifstream','ofstream','fstream','function','iterator','const_iterator',
  'unique_ptr','shared_ptr','weak_ptr','optional','variant','any','string_view',
]);

function highlightCpp(code: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const re = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')|(\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?[fLuUlL]*\b)|([A-Za-z_]\w*)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(code)) !== null) {
    if (m.index > last) out.push(code.slice(last, m.index));
    const cls = m[1] ? 'tok-com' : m[2] ? 'tok-str' : m[3] ? 'tok-num' : CXX_KEYWORDS.has(m[4]) ? 'tok-kw' : undefined;
    out.push(
      cls ? (
        <span key={k++} className={cls}>
          {m[0]}
        </span>
      ) : (
        m[0]
      ),
    );
    last = re.lastIndex;
  }
  if (last < code.length) out.push(code.slice(last));
  return out;
}

type Segment = { kind: 'text'; text: string } | { kind: 'code'; lang: string; code: string };

function splitCode(content: string): Segment[] {
  const segs: Segment[] = [];
  const re = /```(\w*)\r?\n([\s\S]*?)```/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    if (m.index > last) segs.push({ kind: 'text', text: content.slice(last, m.index) });
    segs.push({ kind: 'code', lang: m[1] || 'code', code: m[2] });
    last = re.lastIndex;
  }
  if (last < content.length) segs.push({ kind: 'text', text: content.slice(last) });
  return segs;
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      window.setTimeout(() => setDone(false), 1600);
    } catch {
      /* clipboard unavailable — leave state unchanged */
    }
  };
  return (
    <button type="button" className="copy-btn" onClick={copy} aria-label="Copy code to clipboard">
      {done ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
      {done ? 'Copied' : 'Copy'}
    </button>
  );
}

// Render inline Markdown (code spans + bold) as React nodes — no innerHTML, so
// assistant output can never inject markup. Block-level ``` fences are handled by
// splitCode above; this covers the inline formatting a chat reply actually uses.
// Italic (*…*) is intentionally NOT rendered — a bare * is common in C++ prose
// (pointers, multiplication) and would false-positive.
function renderInline(text: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const re = /(`[^`\n]+`)|(\*\*[^*\n]+?\*\*)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1]) out.push(<code key={k++} className="chat-inline-code">{m[1].slice(1, -1)}</code>);
    else if (m[2]) out.push(<strong key={k++}>{m[2].slice(2, -2)}</strong>);
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function MessageBody({
  content,
  onInsert,
}: {
  content: string;
  /** When provided (persisted assistant message), each code block gets an
   *  explicit "Insert into editor" action — the assistant never writes to the
   *  editor on its own. */
  onInsert?: (code: string) => void;
}) {
  const segs = splitCode(content);
  return (
    <>
      {segs.map((s, i) =>
        s.kind === 'text' ? (
          <span key={i}>{renderInline(s.text)}</span>
        ) : (
          <div className="chat-code" key={i}>
            <div className="chat-code-head">
              <span>{s.lang}</span>
              <span style={{ display: 'inline-flex', gap: 8 }}>
                {onInsert && (
                  <button
                    type="button"
                    className="copy-btn"
                    onClick={() => onInsert(s.code)}
                    aria-label="Insert this code block into the editor at the cursor"
                  >
                    <ArrowDownToLine size={12} aria-hidden="true" />
                    Insert into editor
                  </button>
                )}
                <CopyButton text={s.code} />
              </span>
            </div>
            <pre>{highlightCpp(s.code)}</pre>
          </div>
        ),
      )}
    </>
  );
}

// ---------- resizable panel helpers ----------

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

/** Default usage fields for optimistic chat bubbles (server rows overwrite them). */
const EMPTY_USAGE_FIELDS = {
  inputTokens: null,
  outputTokens: null,
  tokensEstimated: false,
  model: '',
  durationMs: null,
  codeGenerated: false,
  copiedToEditor: false,
} as const;

export default function Workbench() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [view, setView] = useState<AssessmentView | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [code, setCode] = useState('');
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<null | 'submit' | 'reset'>(null);
  const [expandedTest, setExpandedTest] = useState<number | null>(null);
  const saveTimer = useRef<number | null>(null);
  const lastSaved = useRef<string>('');
  // Monaco instance handle, for the assistant's explicit insert-into-editor action.
  const editorRef = useRef<monacoEditor.IStandaloneCodeEditor | null>(null);
  // Latest editor text. The save path reads this ref (not the `code` state) so a
  // debounced timer that captured an older render still persists exactly what is
  // on screen — this is what stops the editor rewinding while typing.
  const codeRef = useRef<string>('');
  // Local clock interpolation so the countdown ticks smoothly between polls.
  const [clockSkew, setClockSkew] = useState(0);
  const [nowTick, setNowTick] = useState(() => Date.now());
  // AI assistant chat (pane only renders when the assessment enables AI assistance).
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [chat, setChat] = useState<AssistantMessage[]>([]);
  const [tokenUsage, setTokenUsage] = useState<AssistantTokenUsage | null>(null);
  const [chatInput, setChatInput] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  // Resizable panels (px), applied as CSS variables on the workbench grid.
  const [leftW, setLeftW] = useState(300);
  const [bottomH, setBottomH] = useState(220);
  const [rightW, setRightW] = useState(340);

  useEffect(() => {
    const t = window.setInterval(() => setNowTick(Date.now()), 500);
    return () => window.clearInterval(t);
  }, []);

  const refresh = useCallback(async () => {
    if (!id) return;
    try {
      const v = await api.getAssessment(id);
      setView(v);
      setError(null);
      return v;
    } catch (e) {
      setError(e);
      return null;
    }
  }, [id]);

  // Initial load + polling. Polling continues in every state so a server-side
  // timeout auto-submit (or a deadline finish while EVALUATED) is picked up and
  // we can navigate to the results.
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    const tick = async () => {
      const v = await refresh();
      if (cancelled || !v) return;
      if (v.status === 'SUBMITTED' || v.status === 'RUNNING_HIDDEN_TESTS') {
        navigate(`/app/results/${id}`, { replace: true });
      }
    };
    void tick();
    const timer = window.setInterval(() => void tick(), 1500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [id, refresh, navigate]);

  // Re-measure client/server clock skew whenever a fresh view arrives.
  useEffect(() => {
    if (view) setClockSkew(view.serverNow - Date.now());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view?.serverNow]);

  // Load the assistant transcript once we know AI assistance is enabled.
  const aiEnabled = !!view?.config.aiAssistanceEnabled;
  useEffect(() => {
    if (!id || !aiEnabled) return;
    let cancelled = false;
    api
      .assistantHistory(id)
      .then((r) => {
        if (!cancelled) setChat(r.messages);
      })
      .catch(() => {
        /* non-fatal: chat simply starts empty */
      });
    return () => {
      cancelled = true;
    };
  }, [id, aiEnabled]);

  // Sync editor content when view changes (initial load, reset, start, or an
  // external edit). Never clobber unsaved local edits: adopt the server's code
  // only when the buffer has no pending changes (codeRef === lastSaved) or the
  // server value changed from the last one we saved/acknowledged.
  useEffect(() => {
    if (!view) return;
    if (view.workingCode != null && view.workingCode !== codeRef.current) {
      const hasUnsavedEdits = codeRef.current !== lastSaved.current;
      const externalChange = view.workingCode !== lastSaved.current;
      if (!hasUnsavedEdits || externalChange) {
        codeRef.current = view.workingCode;
        lastSaved.current = view.workingCode;
        setCode(view.workingCode);
        setDirty(false);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view?.workingCode, view?.status]);

  const editable = view?.status === 'IN_PROGRESS' || view?.status === 'EVALUATED';
  const canSubmitNow =
    view?.status === 'IN_PROGRESS' || (view?.status === 'EVALUATED' && view.canRevise);
  const displayedRemaining =
    view?.deadlineAt != null ? Math.max(0, view.deadlineAt - nowTick - clockSkew) : null;

  const saveCodeNow = useCallback(async () => {
    if (!id) return;
    // Read the latest text from the ref, not the `code` state: the debounced
    // timer may have captured an older render, but the ref is always current.
    const current = codeRef.current;
    if (current === lastSaved.current) return; // nothing new to persist
    try {
      await api.saveCode(id, current);
      lastSaved.current = current;
      // Keep the UI flag honest if more typing landed while this save was in flight.
      setDirty(codeRef.current !== current);
    } catch (e) {
      setError(e);
    }
  }, [id]);

  const onCodeChange = (value: string | undefined) => {
    const next = value ?? '';
    codeRef.current = next; // record immediately so the debounced save uses it
    setCode(next);
    setDirty(true);
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      void saveCodeNow();
    }, 1000);
  };

  // Generic pointer-drag resize. `sign` flips the axis direction where needed
  // (dragging the results top edge up grows it; dragging the assistant's left
  // edge left grows it).
  const startResize = (
    e: React.PointerEvent<HTMLElement>,
    opts: { axis: 'x' | 'y'; sign: number; get: () => number; set: (n: number) => void; min: number; max: number },
  ) => {
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    el.classList.add('dragging');
    const startPos = opts.axis === 'x' ? e.clientX : e.clientY;
    const startSize = opts.get();
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.userSelect = 'none';
    const move = (ev: PointerEvent) => {
      const cur = opts.axis === 'x' ? ev.clientX : ev.clientY;
      opts.set(clamp(startSize + opts.sign * (cur - startPos), opts.min, opts.max));
    };
    const up = () => {
      el.classList.remove('dragging');
      document.body.style.userSelect = prevUserSelect;
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  const runTests = async () => {
    if (!id) return;
    setBusy('run');
    setError(null);
    try {
      await saveCodeNow();
      await api.runTests(id);
      await refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  const doSubmit = async () => {
    if (!id) return;
    setBusy('submit');
    setError(null);
    try {
      await saveCodeNow();
      await api.submit(id);
      navigate(`/app/results/${id}`, { replace: true });
    } catch (e) {
      setError(e);
      setBusy(null);
    } finally {
      setConfirm(null);
    }
  };

  const doReset = async () => {
    if (!id) return;
    setBusy('reset');
    try {
      const v = await api.reset(id);
      setView(v);
      const wc = v.workingCode ?? '';
      codeRef.current = wc;
      lastSaved.current = wc;
      setCode(wc);
      setDirty(false);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
      setConfirm(null);
    }
  };

  const startAssessment = async () => {
    if (!id) return;
    setBusy('start');
    setError(null);
    try {
      const v = await api.start(id);
      setView(v);
      const wc = v.workingCode ?? '';
      codeRef.current = wc;
      lastSaved.current = wc;
      setCode(wc);
      setDirty(false);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  const requestHint = async () => {
    if (!id) return;
    setBusy('hint');
    setError(null);
    try {
      await api.hint(id);
      await refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  const sendChat = async () => {
    if (!id || !chatInput.trim() || chatBusy) return;
    const message = chatInput.trim();
    setChatInput('');
    setChatBusy(true);
    setError(null);
    // Optimistic user bubble; negative ids cannot collide with server ids.
    setChat((c) => [
      ...c,
      {
        id: -Date.now(),
        ts: Date.now(),
        role: 'user' as const,
        content: message,
        blocked: false,
        ...EMPTY_USAGE_FIELDS,
      },
    ]);
    try {
      const r = await api.assistantAsk(id, message, code);
      setChat((c) => [
        ...c,
        {
          // The server id keeps copy-to-editor attribution possible.
          id: r.messageId,
          ts: Date.now(),
          role: 'assistant' as const,
          content: r.reply,
          blocked: r.blocked,
          ...EMPTY_USAGE_FIELDS,
        },
      ]);
      setTokenUsage(r.usage);
    } catch (e) {
      setError(e);
      setChat((c) => c.slice(0, -1)); // drop the optimistic bubble on failure
      setChatInput(message);
      // A budget-exhaustion 409 must show its banner promptly — pull the fresh
      // budget state instead of waiting for the next poll.
      void refresh();
    } finally {
      setChatBusy(false);
    }
  };

  /** Explicit candidate action: insert an AI code block at the editor cursor.
   *  The buffer change flows through the normal debounced save + snapshot path;
   *  this call only records the attribution to the source message. */
  const insertIntoEditor = async (messageId: number, block: string) => {
    if (!id) return;
    const ed = editorRef.current;
    if (!ed) return;
    const pos = ed.getPosition() ?? { lineNumber: 1, column: 1 };
    // Insert on a fresh line: splicing at a mid-line cursor glued the block onto
    // the existing code (and into the snapshots) — e.g. `...% n;long long ...`.
    const prefix = pos.column === 1 ? '' : '\n';
    ed.executeEdits('ai-insert', [
      {
        range: {
          startLineNumber: pos.lineNumber,
          startColumn: pos.column,
          endLineNumber: pos.lineNumber,
          endColumn: pos.column,
        },
        text: `${prefix}${block}\n`,
      },
    ]);
    ed.focus();
    try {
      await api.assistantInsert(id, messageId);
    } catch (e) {
      setError(e);
    }
  };

  const finish = async () => {
    if (!id) return;
    setBusy('finish');
    try {
      await api.finish(id);
      navigate(`/app/results/${id}`, { replace: true });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  if (!view && !error) {
    return (
      <div className="status-screen">
        <div className="card generating-card">
          <span className="spinner" aria-hidden="true" />
          <div className="muted">Loading assessment…</div>
        </div>
      </div>
    );
  }

  if (!view) {
    return (
      <div style={{ padding: 24 }}>
        <ErrorNote error={error} />
        <Link to="/app" className="btn btn-secondary">
          Back to dashboard
        </Link>
      </div>
    );
  }

  // ----- non-playable states -----
  if (view.status === 'GENERATING_QUESTION') {
    const gp = view.generationProgress;
    const stages = [
      { label: 'Thinking of a question', state: gp?.ideation ?? 'pending' },
      { label: 'Generating the challenge', state: gp?.generating ?? 'pending' },
      { label: 'Validating in the sandbox', state: gp?.validating ?? 'pending' },
    ];
    const fixing = gp?.phase === 'fixing';
    return (
      <div className="status-screen">
        <h1 className="sr-only">Assessment workbench</h1>
        <div className="card generating-card">
          <h2 style={{ margin: '0 0 6px', fontSize: 'var(--text-xl)' }}>Creating your question</h2>
          <p className="muted" style={{ fontSize: 'var(--text-sm)', marginBottom: 18 }}>
            {fixing
              ? 'Fixing a few more things — regenerating so every hidden test is correct.'
              : 'Designing the concept, generating the challenge, then validating it in the sandbox.'}
          </p>
          <ol className="stage-list">
            {stages.map((s, i) => (
              <li key={s.label} className={`stage-row stage-${s.state}`}>
                <span className="stage-icon">
                  {s.state === 'done' ? (
                    <Check size={16} strokeWidth={3} style={{ color: 'var(--ok)' }} aria-hidden="true" />
                  ) : s.state === 'running' ? (
                    <span className="spinner" aria-hidden="true" />
                  ) : (
                    <span
                      className={`stage-dot${s.state === 'pending' ? ' stage-dot-idle' : ''}`}
                      aria-hidden="true"
                    />
                  )}
                </span>
                <span className="stage-label">
                  {i + 1}. {s.label}
                </span>
                <span className="stage-state">
                  {s.state === 'done'
                    ? 'done'
                    : s.state === 'running'
                      ? 'running…'
                      : s.state === 'fixing'
                        ? 'fixing…'
                        : s.state === 'failed'
                          ? 'failed'
                          : 'waiting'}
                </span>
              </li>
            ))}
          </ol>
          {gp != null && gp.attempt > 1 && (
            <p className="muted" style={{ fontSize: 'var(--text-xs)', marginTop: 10 }}>
              Fix attempt {gp.attempt} of 3
            </p>
          )}
          <div style={{ marginTop: 18, display: 'flex', justifyContent: 'center' }}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={busy === 'cancel'}
              onClick={async () => {
                setBusy('cancel');
                try {
                  await api.cancelGeneration(view.id);
                } catch {
                  /* generation may have just finished — refresh shows the new state */
                } finally {
                  await refresh();
                  setBusy(null);
                }
              }}
            >
              <X size={14} aria-hidden="true" />
              {busy === 'cancel' ? 'Cancelling…' : 'Cancel generation'}
            </button>
          </div>
          {error != null && (
            <div style={{ marginTop: 14, textAlign: 'left' }}>
              <ErrorNote error={error} />
              <p className="muted" style={{ fontSize: 'var(--text-sm)' }}>
                Lost connection while polling — retrying automatically.{' '}
                <Link to="/app">Back to dashboard</Link>
              </p>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (view.status === 'IDLE') {
    return (
      <div className="status-screen">
        <h1 className="sr-only">Assessment workbench</h1>
        <ErrorNote error={view.lastError ? new Error(view.lastError) : null} />
        <div className="card" style={{ textAlign: 'center' }}>
          <h2 style={{ marginBottom: 8, fontSize: 'var(--text-xl)' }}>
            {view.lastError ? 'Question generation failed' : 'No question generated yet'}
          </h2>
          <p className="muted" style={{ fontSize: 'var(--text-sm)', marginBottom: 16 }}>
            {view.lastError
              ? 'No assessment was created from this attempt. You can retry generation or go back.'
              : 'This assessment has not produced a question yet. You can retry generation or go back.'}
          </p>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy === 'retry'}
              onClick={async () => {
                setBusy('retry');
                try {
                  await api.retryGeneration(view.id);
                  await refresh();
                } catch (e) {
                  setError(e);
                } finally {
                  setBusy(null);
                }
              }}
            >
              {busy === 'retry' ? 'Retrying…' : 'Retry generation'}
            </button>
            <Link to="/app" className="btn btn-secondary">
              Back to dashboard
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (view.status === 'CANCELLED') {
    return (
      <div className="status-screen">
        <h1 className="sr-only">Assessment workbench</h1>
        <div className="card" style={{ textAlign: 'center' }}>
          <span className="cancelled-icon" aria-hidden="true">
            <X size={22} strokeWidth={2.5} />
          </span>
          <h2 style={{ marginBottom: 8, fontSize: 'var(--text-xl)' }}>Generation cancelled</h2>
          <p className="muted" style={{ fontSize: 'var(--text-sm)', marginBottom: 16 }}>
            You stopped question generation, so no assessment was created from this attempt. You
            can start over or go back.
          </p>
          <ErrorNote error={error} />
          <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy === 'retry'}
              onClick={async () => {
                setBusy('retry');
                try {
                  await api.retryGeneration(view.id);
                  await refresh();
                } catch (e) {
                  setError(e);
                } finally {
                  setBusy(null);
                }
              }}
            >
              {busy === 'retry' ? 'Retrying…' : 'Generate again'}
            </button>
            <Link to="/app" className="btn btn-secondary">
              Back to dashboard
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (view.status === 'READY') {
    return (
      <div className="status-screen">
        <h1 className="sr-only">Assessment workbench</h1>
        <div className="card" style={{ textAlign: 'center' }}>
          <span className="ready-check" aria-hidden="true">
            <Check size={22} strokeWidth={3} />
          </span>
          <h2 style={{ marginBottom: 4, fontSize: 'var(--text-xl)' }}>Your question is ready</h2>
          <p style={{ margin: '0 0 10px', fontWeight: 600, fontSize: 'var(--text-md)' }}>
            {view.question?.title}
          </p>
          <p className="muted" style={{ fontSize: 'var(--text-sm)', marginBottom: 16 }}>
            Validated in the sandbox. Starting begins the {view.config.durationMin}-minute clock —
            the starter code is loaded and the timer cannot be paused.
          </p>
          <ErrorNote error={error} />
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy === 'start'}
            onClick={startAssessment}
          >
            {busy === 'start' ? 'Starting…' : 'Start assessment'}
          </button>
        </div>
      </div>
    );
  }

  // ----- playable states: IN_PROGRESS / EVALUATED / REPORT_GENERATED -----
  const q = view.question!;
  const lastRun = view.visibleRuns.at(-1);
  const aiPaneOpen = !!view.config.aiAssistanceEnabled && assistantOpen;
  const lowTime = displayedRemaining != null && displayedRemaining < 120_000;

  return (
    <div
      className={`workbench${aiPaneOpen ? ' assistant-open' : ''}`}
      style={
        {
          '--wb-left': `${leftW}px`,
          '--wb-bottom': `${bottomH}px`,
          '--wb-right': `${rightW}px`,
        } as React.CSSProperties
      }
    >
      <h1 className="sr-only">Assessment workbench</h1>

      {/* ---- left: problem + constraints + examples + hints ---- */}
      <section className="pane pane-problem" aria-label="Problem description">
        <div className="pane-header">
          <span>Problem</span>
          <div style={{ flex: 1 }} />
          {displayedRemaining != null && (view.status === 'IN_PROGRESS' || view.status === 'EVALUATED') && (
            <span className={`timer${lowTime ? ' low' : ''}`} title="Time remaining">
              <Clock size={13} aria-hidden="true" />
              <span className="sr-only">Time remaining: </span>
              {fmtTime(displayedRemaining)}
            </span>
          )}
          {view.aiBudget && (view.status === 'IN_PROGRESS' || view.status === 'EVALUATED') && (
            <span
              className={`budget-chip${view.aiBudget.remainingTokens <= 0 || view.aiBudget.exhausted ? ' low' : ''}`}
              title="Remaining AI token budget and requests (the assistant is blocked once either is exhausted)"
            >
              <Sparkles size={13} aria-hidden="true" />
              <span className="sr-only">AI budget remaining: </span>
              {fmtTokens(view.aiBudget.remainingTokens)}/{fmtTokens(view.aiBudget.totalTokens)}
              {' · '}
              {view.aiBudget.requestsUsed}/{view.aiBudget.requestsMax} req
            </span>
          )}
        </div>
        <div className="pane-scroll">
          <h2 className="problem-title">{q.title}</h2>
          <div className="problem-meta">
            <span className={TYPE_PILL[view.config.type] ?? 'pill'}>
              {TYPE_LABEL[view.config.type] ?? view.config.type}
            </span>
            <span className="pill pill-accent">{q.difficulty}</span>
            <span className="pill">{q.topic}</span>
            <span className="pill" title="Hidden tests are sealed until you submit">
              <Lock size={11} aria-hidden="true" /> {view.question?.hiddenCount} hidden
            </span>
          </div>
          <div className="problem-section">
            <h3>Statement</h3>
            <p>{q.statement}</p>
          </div>
          <div className="problem-section">
            <h3>Input</h3>
            <p>{q.inputFormat}</p>
          </div>
          <div className="problem-section">
            <h3>Output</h3>
            <p>{q.outputFormat}</p>
          </div>
          <div className="problem-section">
            <h3>Constraints</h3>
            <p>{q.constraints}</p>
          </div>
          <div className="problem-section">
            <h3>Expected behaviour</h3>
            <p>{q.expectedBehaviour}</p>
          </div>
          <div className="problem-section">
            <h3>Examples</h3>
            {q.examples.map((ex, i) => (
              <pre key={i}>
                {`input:\n${ex.input.trimEnd()}\nexpected:\n${ex.expectedOutput.trimEnd()}`}
              </pre>
            ))}
          </div>
          <div className="problem-section">
            <h3>Expected complexity</h3>
            <p className="mono">
              time {q.timeComplexity} · space {q.spaceComplexity}
            </p>
          </div>

          {view.hints.enabled && (
            <div className="problem-section">
              <h3>
                Hints ({view.hints.revealed.length}/{view.hints.max})
              </h3>
              {view.hints.revealed.map((h) => (
                <div className="hint-item" key={h.index}>
                  <strong>Hint {h.index}:</strong> {h.text}
                </div>
              ))}
              {view.hints.revealed.length < view.hints.max && view.status === 'IN_PROGRESS' && (
                <button
                  type="button"
                  className="btn btn-sm btn-secondary"
                  disabled={busy === 'hint'}
                  onClick={requestHint}
                  title="Costs points from your score — see the report's scoring section"
                >
                  {busy === 'hint' ? 'Requesting…' : `Request hint ${view.hints.revealed.length + 1}/${view.hints.max}`}
                </button>
              )}
            </div>
          )}
        </div>
        <div
          className="resizer resizer-v"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize problem panel"
          onPointerDown={(e) =>
            startResize(e, { axis: 'x', sign: 1, get: () => leftW, set: setLeftW, min: 220, max: 480 })
          }
        />
      </section>

      {/* ---- center: editor over results ---- */}
      <div className="workbench-center">
        <section className="pane pane-editor" aria-label="Code editor">
          <div className="pane-header">
            <span className="file-tab">
              <FileCode2 size={13} aria-hidden="true" />
              main.cpp
            </span>
            {dirty && (
              <span className="dirty-dot" title="Unsaved changes">
                <span className="sr-only">Unsaved changes</span>
              </span>
            )}
            <span className="pill" title="This assessment supports C++17 only">
              C++17
            </span>
            <div style={{ flex: 1 }} />
            {view.config.aiAssistanceEnabled && (
              <button
                type="button"
                className={`btn btn-sm ${assistantOpen ? 'btn-secondary' : 'btn-ghost'}`}
                aria-expanded={assistantOpen}
                onClick={() => setAssistantOpen((o) => !o)}
                title={
                  view.aiBudget?.mode === 'collaborative'
                    ? 'AI coding assistant (experimental) — explains, debugs, reviews and generates code on request, inside the token budget'
                    : 'Read-only AI assistant — helps you understand and build; never writes your solution'
                }
              >
                <Sparkles size={13} aria-hidden="true" />
                AI assistant
              </button>
            )}
            {view.status === 'EVALUATED' && (
              <span className="pill pill-ok">Evaluated — revise &amp; resubmit allowed</span>
            )}
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={view.status !== 'IN_PROGRESS' || busy === 'reset'}
              onClick={() => setConfirm('reset')}
              title={
                view.status === 'IN_PROGRESS'
                  ? 'Reset to the original starter code'
                  : 'Reset is only available while the assessment is in progress'
              }
            >
              <RotateCcw size={13} aria-hidden="true" />
              Reset
            </button>
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              disabled={!editable || busy === 'run'}
              onClick={runTests}
            >
              <Play size={13} aria-hidden="true" />
              {busy === 'run' ? 'Running…' : 'Run visible tests'}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={!canSubmitNow || busy === 'submit'}
              onClick={() => setConfirm('submit')}
              title={
                canSubmitNow
                  ? 'Freeze this attempt and run the hidden tests'
                  : view.attemptsUsed >= view.maxAttempts
                    ? 'No submission attempts remaining'
                    : 'Submissions are closed for this assessment'
              }
            >
              {view.status === 'EVALUATED' && view.canRevise ? 'Resubmit' : 'Submit'}
            </button>
          </div>
          <div className="editor-host">
            <Editor
              height="100%"
              language="cpp"
              theme={dapMonacoTheme()}
              value={code}
              onChange={onCodeChange}
              onMount={(editor) => {
                editorRef.current = editor;
                // Exposed for automated UI tests (tests/e2e); harmless in production.
                (window as unknown as { __dapEditor?: unknown }).__dapEditor = editor;
              }}
              options={{
                readOnly: !editable,
                fontSize: 13.5,
                fontFamily: "'JetBrains Mono', ui-monospace, 'SF Mono', 'Cascadia Code', Menlo, Consolas, monospace",
                fontLigatures: false,
                lineNumbers: 'on',
                minimap: { enabled: false },
                scrollBeyondLastLine: false,
                wordWrap: 'off',
                tabSize: 4,
                detectIndentation: false,
                renderWhitespace: 'none',
                automaticLayout: true,
                bracketPairColorization: { enabled: true },
                smoothScrolling: false,
                padding: { top: 10 },
                overviewRulerBorder: false,
              }}
            />
          </div>
        </section>

        <section className="pane pane-results" aria-label="Test results">
          <div
            className="resizer resizer-h"
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize results panel"
            onPointerDown={(e) =>
              startResize(e, { axis: 'y', sign: -1, get: () => bottomH, set: setBottomH, min: 90, max: 460 })
            }
          />
          <div className="pane-header">
            <span>Results</span>
            <div style={{ flex: 1 }} />
            {lastRun && <TestStrip results={lastRun.results} />}
          </div>
          <div className="pane-scroll">
            {/* Dedicated live region: announces run summaries without re-reading
                interactive controls or expanding detail panels. */}
            <div className="sr-only" aria-live="polite" role="status">
              {lastRun &&
                (lastRun.compileOk
                  ? `Latest visible test run: ${lastRun.results.filter((r) => r.passed).length} of ${lastRun.results.length} tests passed.`
                  : 'Latest run: compilation failed.')}
            </div>
            <ErrorNote error={error} />
            {view.status === 'EVALUATED' && (
              <div className="banner banner-info">
                <div className="banner-body">
                  <div className="banner-title">Evaluation complete</div>
                  Score {view.score?.total ?? '—'}/100 ({view.score?.band}). Attempts used:{' '}
                  {view.attemptsUsed}/{view.maxAttempts}.{' '}
                  {view.canRevise
                    ? 'Edit the code and submit again to revise, or finish to generate the report.'
                    : 'Finishing will generate your report.'}
                  <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
                    <Link to={`/app/results/${view.id}`} className="btn btn-sm btn-secondary">
                      View results
                    </Link>
                    {view.canFinish && (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={busy === 'finish'}
                        onClick={finish}
                      >
                        {busy === 'finish' ? 'Finishing…' : 'Finish & generate report'}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {!lastRun && (
              <p className="muted" style={{ fontSize: 'var(--text-sm)' }}>
                Run the visible tests to check your code. Hidden tests ({view.question?.hiddenCount})
                stay sealed until you submit.
              </p>
            )}

            {lastRun && !lastRun.compileOk && (
              <div>
                <div className="compile-line" style={{ color: 'var(--danger)' }}>
                  <X size={14} aria-hidden="true" /> Compilation failed
                </div>
                <pre className="compiler-output">{lastRun.compileOutput || '(no compiler output)'}</pre>
              </div>
            )}

            {lastRun?.compileOk && (
              <div>
                <div className="compile-line" style={{ color: 'var(--ok)' }}>
                  <Check size={14} aria-hidden="true" /> Compiled —{' '}
                  {lastRun.results.filter((r) => r.passed).length}/
                  {lastRun.results.length} visible tests passed
                  <span className="muted" style={{ fontWeight: 400, marginLeft: 6 }}>
                    ({Math.round(lastRun.durationMs)}ms)
                  </span>
                </div>
                {lastRun.results.map((r) => {
                  const meta = view.visibleTestsMeta.find((m) => m.testId === r.testId);
                  const open = expandedTest === r.testId;
                  return (
                    <div className="test-detail" key={r.testId}>
                      <button
                        type="button"
                        className="test-detail-head"
                        onClick={() => setExpandedTest(open ? null : r.testId)}
                        aria-expanded={open}
                      >
                        <span
                          aria-hidden="true"
                          style={{ color: r.passed ? 'var(--ok)' : 'var(--danger)', display: 'inline-flex' }}
                        >
                          {r.passed ? <Check size={14} /> : <X size={14} />}
                        </span>
                        <span className="sr-only">{r.passed ? 'passed' : 'failed'}</span>
                        <span>Test {r.testId}</span>
                        <span className="muted" style={{ fontSize: 'var(--text-xs)' }}>
                          {r.runtimeMs != null ? `${r.runtimeMs}ms` : 'n/a'}
                          {r.memKb != null ? ` · ${r.memKb}KB` : ''}
                        </span>
                        <div style={{ flex: 1 }} />
                        <span aria-hidden="true" style={{ color: 'var(--ink-3)', display: 'inline-flex' }}>
                          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                        </span>
                      </button>
                      {open && meta && (
                        <div className="test-detail-body">
                          <div>
                            <span className="kv-label">Input:</span>
                          </div>
                          <pre>{meta.input}</pre>
                          <div>
                            <span className="kv-label">Expected:</span>
                          </div>
                          <pre>{meta.expectedOutput}</pre>
                          <div>
                            <span className="kv-label">Actual:</span>
                          </div>
                          <pre>{r.actual ?? '(no output)'}</pre>
                          {r.error && (
                            <div style={{ color: 'var(--danger)' }}>Error: {r.error}</div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* ---- right: AI assistant (only when the assessment enables it) ---- */}
      {view.config.aiAssistanceEnabled && assistantOpen && (
        <section className="pane pane-assistant" aria-label="AI assistant">
          <div className="pane-header">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Sparkles size={13} aria-hidden="true" style={{ color: 'var(--accent)' }} />
              AI assistant
            </span>
            <span
              className="assist-level"
              title={
                view.aiBudget?.mode === 'collaborative'
                  ? 'Experimental collaborative mode: generates, reviews and debugs code on request within the token budget. It cannot see hidden tests or the reference solution, never claims to have run code, and never edits your buffer — insertions are always your explicit action.'
                  : 'Read-only reference: helps you understand the problem, syntax, concepts and errors. It never writes your solution and never judges your code — the program is yours to write.'
              }
            >
              <ShieldCheck size={10} aria-hidden="true" />{' '}
              {view.aiBudget?.mode === 'collaborative' ? 'collaborative · experimental' : 'guarded'}
            </span>
            <div style={{ flex: 1 }} />
            <button
              type="button"
              className="icon-btn"
              aria-label="Close AI assistant"
              onClick={() => setAssistantOpen(false)}
            >
              <X size={15} aria-hidden="true" />
            </button>
          </div>
          <div className="chat-scroll">
            <p className="chat-note">
              {view.aiBudget?.mode === 'collaborative'
                ? 'The assistant sees only the code you share and the problem statement. It cannot see hidden tests or the reference solution, it never runs your code or claims it passes, and it never edits your buffer — generated code enters the editor only when you explicitly insert it. Replies count against the token budget shown below.'
                : 'The assistant sees only the code you share and the problem statement. It cannot see hidden tests or the reference solution. It is a read-only C++ reference — it helps you understand the problem, syntax, concepts and errors, but it will not write your solution or judge your code; the program is yours to write.'}
            </p>
            {chat.length === 0 && !chatBusy && (
              <p className="muted" style={{ fontSize: 'var(--text-sm)', margin: 0 }}>
                Ask about your code — "what does the loop on line 14 do?", "what does this
                compiler error mean?", or "how do I declare an unordered_map?"
              </p>
            )}
            {chat.map((m) => (
              <div key={m.id} className={`chat-msg ${m.role}`}>
                <span className="chat-who">{m.role === 'user' ? 'You' : 'Assistant'}</span>
                {m.role === 'assistant' && m.blocked && (
                  <div className="chat-blocked" role="status">
                    <AlertTriangle size={12} aria-hidden="true" /> blocked by answer protection
                  </div>
                )}
                <div className="chat-bubble">
                  <MessageBody
                    content={m.content}
                    onInsert={
                      m.id > 0 && editable
                        ? (block) => void insertIntoEditor(m.id, block)
                        : undefined
                    }
                  />
                </div>
              </div>
            ))}
            {chatBusy && (
              <div className="chat-msg assistant">
                <span className="chat-who">Assistant</span>
                <div className="chat-thinking">
                  <span className="dots" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                  Thinking…
                </div>
              </div>
            )}
          </div>
          {(tokenUsage || view.aiBudget) && (
            <div className="token-usage" role="status" aria-label="Token usage">
              {tokenUsage && (
                <span>
                  This reply: ↑ {tokenUsage.inputTokens.toLocaleString()} in
                  {tokenUsage.estimated ? ' (est.)' : ''} /{' '}
                  {tokenUsage.inputBudget.toLocaleString()} budget
                  {tokenUsage.outputTokens != null && (
                    <span> · ↓ {tokenUsage.outputTokens.toLocaleString()} out</span>
                  )}
                  {tokenUsage.summarised && <span> · older context summarised</span>}
                </span>
              )}
              {view.aiBudget && (
                <span>
                  Session: {view.aiBudget.usedTokens.toLocaleString()}/
                  {view.aiBudget.totalTokens.toLocaleString()} tokens
                  {view.aiBudget.estimatedTurns > 0 && <span> (some estimates)</span>} ·{' '}
                  {view.aiBudget.requestsUsed}/{view.aiBudget.requestsMax} requests · cap{' '}
                  {view.aiBudget.perResponseLimit}/reply
                  {view.aiBudget.reasoningLevel !== 'off' && !view.aiBudget.reasoningApplied && (
                    <span> · reasoning not applied by this endpoint</span>
                  )}
                </span>
              )}
            </div>
          )}
          {view.aiBudget?.exhausted && (
            <div className="banner banner-warn" role="status" style={{ margin: '0 var(--space-3) 8px' }}>
              <div className="banner-body" style={{ fontSize: 'var(--text-xs)' }}>
                <strong>AI budget exhausted</strong> (the{' '}
                {view.aiBudget.exhausted === 'tokens' ? 'token budget' : 'request limit'} was
                reached). Your conversation is preserved — keep solving with the editor and the
                visible tests.
              </div>
            </div>
          )}
          <div className="chat-input-row">
            <textarea
              className="input chat-input"
              rows={2}
              placeholder={
                view.aiBudget?.exhausted
                  ? 'AI budget exhausted — the assistant is blocked for this assessment.'
                  : 'Ask about your code, a bug, syntax, or how to debug it…'
              }
              value={chatInput}
              disabled={chatBusy || !editable || !!view.aiBudget?.exhausted}
              onChange={(e) => setChatInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void sendChat();
                }
              }}
              aria-label="Message the AI assistant"
            />
            <button
              type="button"
              className="btn btn-sm btn-primary chat-send"
              onClick={() => void sendChat()}
              disabled={chatBusy || !editable || !chatInput.trim() || !!view.aiBudget?.exhausted}
              aria-label="Send message"
            >
              <Send size={14} aria-hidden="true" />
            </button>
          </div>
          <div
            className="resizer resizer-v"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize assistant panel"
            onPointerDown={(e) =>
              startResize(e, { axis: 'x', sign: -1, get: () => rightW, set: setRightW, min: 280, max: 560 })
            }
          />
        </section>
      )}

      <ConfirmDialog
        open={confirm === 'submit'}
        title={view.maxAttempts > 1 ? 'Submit solution?' : 'Submit final solution?'}
        body={
          <>
            This freezes your current code (attempt {view.attemptsUsed + 1} of {view.maxAttempts}),
            runs the {view.question?.hiddenCount} hidden tests, and cannot be undone
            {displayedRemaining != null && displayedRemaining > 0
              ? ` — ${fmtTime(displayedRemaining)} remaining on the clock.`
              : '.'}
            {view.maxAttempts > 1 ? (
              <span> With multiple attempts you may revise and resubmit afterwards.</span>
            ) : null}
          </>
        }
        confirmLabel="Submit"
        onConfirm={doSubmit}
        onCancel={() => setConfirm(null)}
      />
      <ConfirmDialog
        open={confirm === 'reset'}
        title="Reset the editor?"
        body={
          view.config.type === 'debugging'
            ? "Your current edits will be discarded and the editor restored to the question's original buggy starter. The change is recorded in your work history."
            : "Your current edits will be discarded and the editor restored to the question's original starting state (empty). The change is recorded in your work history."
        }
        confirmLabel="Reset"
        danger
        onConfirm={doReset}
        onCancel={() => setConfirm(null)}
      />
    </div>
  );
}