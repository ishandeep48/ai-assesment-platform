import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import type { AssessmentView } from '@shared/types';
import { ErrorNote } from '../App';

/**
 * Copy text to the clipboard on any OS/browser. Tries the modern Clipboard API
 * first (needs a secure context — localhost or https, which is how the app is
 * served), then falls back to a hidden textarea + execCommand so it still works
 * over plain-HTTP LAN addresses or in older browsers.
 */
async function copyToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* fall through to the legacy path */
    }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '0';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export default function Results() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [view, setView] = useState<AssessmentView | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [copyState, setCopyState] = useState<'idle' | 'copying' | 'ok' | 'fail'>('idle');
  const copyTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    let timer: number | undefined;
    // Poll while the server is still running hidden tests: the workbench may
    // navigate here as soon as the status turns transient (SUBMITTED), before
    // the evaluation finishes.
    const load = async () => {
      try {
        const v = await api.getAssessment(id);
        if (cancelled) return;
        setView(v);
        setError(null);
        if (v.status === 'SUBMITTED' || v.status === 'RUNNING_HIDDEN_TESTS') {
          timer = window.setTimeout(load, 1000);
        }
      } catch (e) {
        if (!cancelled) setError(e);
      }
    };
    void load();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [id]);

  async function copyReport() {
    if (!id || copyState === 'copying') return;
    if (copyTimer.current) window.clearTimeout(copyTimer.current);
    setCopyState('copying');
    try {
      const res = await fetch(api.reportUrl(id));
      if (!res.ok) throw new Error('report fetch failed');
      const markdown = await res.text();
      setCopyState((await copyToClipboard(markdown)) ? 'ok' : 'fail');
    } catch {
      setCopyState('fail');
    }
    copyTimer.current = window.setTimeout(() => setCopyState('idle'), 2500);
  }

  if (!view && !error) {
    return (
      <div className="generating-card">
        <span className="spinner" aria-hidden="true" />
        <div className="muted">Loading results…</div>
      </div>
    );
  }
  if (!view) {
    return (
      <div>
        <ErrorNote error={error} />
        <Link to="/app" className="btn btn-secondary">
          Back to dashboard
        </Link>
      </div>
    );
  }

  const preSubmit = !['SUBMITTED', 'RUNNING_HIDDEN_TESTS', 'EVALUATED', 'REPORT_GENERATED'].includes(
    view.status,
  );
  if (preSubmit) {
    const blurb =
      view.status === 'IDLE'
        ? 'This assessment never reached a submission — there are no results to show.'
        : view.status === 'GENERATING_QUESTION'
          ? 'The question is still being generated. Results appear after you submit and the hidden tests run.'
          : 'Results appear after you submit and the hidden tests run.';
    return (
      <div style={{ maxWidth: 560, margin: '48px auto', padding: '0 16px' }}>
        <div className="card" style={{ textAlign: 'center' }}>
          <h1 style={{ marginBottom: 8, fontSize: 'var(--text-xl)' }}>Not submitted yet</h1>
          <p className="muted" style={{ fontSize: 'var(--text-sm)', marginBottom: 16 }}>
            {blurb}
          </p>
          <Link to={`/app/assessment/${view.id}`} className="btn btn-primary">
            Go to assessment
          </Link>
        </div>
      </div>
    );
  }

  const finish = async () => {
    if (!id) return;
    setBusy(true);
    try {
      await api.finish(id);
      const v = await api.getAssessment(id);
      setView(v);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const score = view.score;
  const hidden = view.hiddenSummary;
  const evaluating = view.status === 'SUBMITTED' || view.status === 'RUNNING_HIDDEN_TESTS';
  const timedOut = view.events.some((e) => e.type === 'timeout_auto_submit');
  const reportAvailable = view.status === 'EVALUATED' || view.status === 'REPORT_GENERATED';

  return (
    <div style={{ maxWidth: 760, margin: '0 auto' }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
        <div style={{ flex: 1 }}>
          <h1 className="page-title">Results — {view.question?.title ?? 'Assessment'}</h1>
          <p className="page-sub">
            {view.question?.topic} · {view.question?.difficulty} · {view.config.durationMin} min
            allowed
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          {reportAvailable ? (
            <>
              <a className="btn btn-primary" href={api.reportUrl(view.id)} download>
                Download Markdown report
              </a>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void copyReport()}
                disabled={copyState === 'copying'}
                aria-live="polite"
              >
                {copyState === 'copying'
                  ? 'Copying…'
                  : copyState === 'ok'
                    ? 'Copied!'
                    : copyState === 'fail'
                      ? 'Copy failed'
                      : 'Copy Markdown'}
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-primary" disabled title="Available once evaluation completes">
              Download Markdown report
            </button>
          )}
        </div>
      </div>

      <ErrorNote error={error} />

      {evaluating && (
        <div className="banner banner-info" role="status">
          <div className="banner-body" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="spinner" aria-hidden="true" />
            Running the hidden tests — results appear here automatically. Your code is frozen.
          </div>
        </div>
      )}

      {timedOut && !evaluating && (
        <div className="banner banner-warn">
          <div className="banner-body">
            <strong>Time expired.</strong> Your latest saved code was auto-submitted when the
            deadline passed.
          </div>
        </div>
      )}

      {view.status === 'EVALUATED' && (
        <div className="banner banner-info">
          <div className="banner-body">
            Evaluation complete. {view.canRevise ? 'You can revise and resubmit.' : 'No attempts remaining.'}{' '}
            Finish to lock in the report.
            <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
              {view.canRevise && (
                <Link to={`/app/assessment/${view.id}`} className="btn btn-sm btn-secondary">
                  Revise &amp; resubmit
                </Link>
              )}
              <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={finish}>
                {busy ? 'Finishing…' : 'Finish & generate report'}
              </button>
            </div>
          </div>
        </div>
      )}

      {score && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div className="score-hero">
            <span className="score-numeral">{score.total}</span>
            <span className="muted" style={{ fontSize: 'var(--text-lg)' }}>/ 100</span>
            <span className="score-band">{score.band}</span>
          </div>
          <table className="table score-table">
            <thead>
              <tr>
                <th>Component</th>
                <th>Points</th>
                <th>Max</th>
                <th>Basis</th>
              </tr>
            </thead>
            <tbody>
              {score.components.map((c) => (
                <tr key={c.name}>
                  <td style={{ fontWeight: 550 }}>{c.name}</td>
                  <td className="points" style={{ color: c.points < 0 ? 'var(--danger)' : undefined }}>
                    {c.points}
                  </td>
                  <td className="points muted">{c.max}</td>
                  <td className="muted" style={{ fontSize: 'var(--text-xs)' }}>
                    {c.detail}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted" style={{ fontSize: 'var(--text-xs)', marginTop: 12 }}>
            Objective platform metric only — not a prediction of any official examination result.
            Subjective code quality is evaluated by the ChatGPT evaluator using the report.
          </p>
        </div>
      )}

      {hidden && (
        <div className="card" style={{ marginBottom: 16 }}>
          <h2 className="section-title" style={{ marginTop: 0 }}>
            Hidden test evaluation
          </h2>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
            <strong>
              {hidden.passed}/{hidden.total} passed
            </strong>
            <div
              className="ratio-bar"
              role="img"
              aria-label={`${hidden.passed} of ${hidden.total} hidden tests passed`}
            >
              <div
                className="ratio-fill"
                style={{ width: `${hidden.total ? (hidden.passed / hidden.total) * 100 : 0}%` }}
              />
            </div>
          </div>
          {(() => {
            const failures = hidden.failureCategories.filter((f) => f.failed > 0);
            return failures.length > 0 ? (
              <div>
                <div className="muted" style={{ fontSize: 'var(--text-sm)', marginBottom: 6 }}>
                  Failure categories:
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {failures.map((f) => (
                    <span key={f.category} className="pill pill-danger">
                      {f.category}: {f.failed}/{f.total} failed
                    </span>
                  ))}
                </div>
              </div>
            ) : (
              <p className="muted" style={{ fontSize: 'var(--text-sm)', margin: 0 }}>
                No failures — every hidden test passed.
              </p>
            );
          })()}
          <p className="muted" style={{ fontSize: 'var(--text-xs)', marginTop: 12, marginBottom: 0 }}>
            Per-test hidden detail is not disclosed — only the aggregate is evaluated and
            reported. Hidden inputs and expected outputs stay out of the app and (unless you
            enabled the educational reveal before submitting) out of the report too.
          </p>
        </div>
      )}

      {view.aiBudget && (
        <div className="card" style={{ marginBottom: 16 }}>
          <h2 className="section-title" style={{ marginTop: 0 }}>
            AI assistant usage
          </h2>
          <div className="kv-row">
            <span className="kv-key">Assistance mode</span>
            <span>{view.aiBudget.mode}</span>
          </div>
          <div className="kv-row">
            <span className="kv-key">Token budget</span>
            <span>
              {view.aiBudget.usedTokens.toLocaleString()} /{' '}
              {view.aiBudget.totalTokens.toLocaleString()} used ·{' '}
              {view.aiBudget.remainingTokens.toLocaleString()} remaining
              {view.aiBudget.exhausted ? ` · exhausted (${view.aiBudget.exhausted} limit)` : ''}
            </span>
          </div>
          <div className="kv-row">
            <span className="kv-key">Requests</span>
            <span>
              {view.aiBudget.requestsUsed} / {view.aiBudget.requestsMax} · cap{' '}
              {view.aiBudget.perResponseLimit} output tokens/reply
            </span>
          </div>
          <div className="kv-row">
            <span className="kv-key">Reasoning</span>
            <span>
              {view.aiBudget.reasoningLevel}
              {view.aiBudget.reasoningLevel !== 'off' && !view.aiBudget.reasoningApplied && (
                <span className="muted"> — not applied by this endpoint/client</span>
              )}
            </span>
          </div>
          <div className="kv-row">
            <span className="kv-key">Recorded turns</span>
            <span>
              {view.aiBudget.blockedTurns} blocked by answer protection ·{' '}
              {view.aiBudget.codeGeneratedTurns} with code · {view.aiBudget.codeInserts} inserted
              into editor
              {view.aiBudget.estimatedTurns > 0 && (
                <span className="muted">
                  {' '}
                  · {view.aiBudget.estimatedTurns} estimated
                </span>
              )}
            </span>
          </div>
          <p className="muted" style={{ fontSize: 'var(--text-xs)', marginTop: 12, marginBottom: 0 }}>
            Per-request figures (actual vs estimated), the full conversation and the collaboration
            analysis are in the Markdown report.
          </p>
        </div>
      )}

      <div className="card">
        <h2 className="section-title" style={{ marginTop: 0 }}>
          Session facts
        </h2>
        <div className="kv-row">
          <span className="kv-key">Submissions used</span>
          <span>
            {view.attemptsUsed} / {view.maxAttempts}
          </span>
        </div>
        <div className="kv-row">
          <span className="kv-key">Visible test runs</span>
          <span>{view.visibleRuns.length}</span>
        </div>
        <div className="kv-row">
          <span className="kv-key">Hints revealed</span>
          <span>{view.hints.revealed.length}</span>
        </div>
        <div className="kv-row">
          <span className="kv-key">Execution sandbox</span>
          <span className="mono">
            {view.sandbox.backend ?? 'none'} ({view.sandbox.tier ?? 'n/a'})
          </span>
        </div>
        <div className="kv-row">
          <span className="kv-key">Report</span>
          <span>{view.reportReady ? 'ready' : 'pending'}</span>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
        <button type="button" className="btn btn-secondary" onClick={() => navigate('/app')}>
          Back to dashboard
        </button>
        {view.canRevise && (
          <Link to={`/app/assessment/${view.id}`} className="btn btn-primary">
            Revise &amp; resubmit
          </Link>
        )}
      </div>
    </div>
  );
}