import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api';
import type { AssessmentSummary } from '@shared/types';
import { ErrorNote } from '../App';

export const STATUS_PILL: Record<string, string> = {
  IDLE: 'pill',
  GENERATING_QUESTION: 'pill pill-accent',
  CANCELLED: 'pill pill-danger',
  READY: 'pill pill-accent',
  IN_PROGRESS: 'pill pill-warn',
  SUBMITTED: 'pill pill-accent',
  RUNNING_HIDDEN_TESTS: 'pill pill-accent',
  EVALUATED: 'pill pill-ok',
  REPORT_GENERATED: 'pill pill-ok',
};

export const STATUS_LABEL: Record<string, string> = {
  IDLE: 'Idle',
  GENERATING_QUESTION: 'Generating',
  CANCELLED: 'Cancelled',
  READY: 'Ready',
  IN_PROGRESS: 'In progress',
  SUBMITTED: 'Submitted',
  RUNNING_HIDDEN_TESTS: 'Evaluating',
  EVALUATED: 'Evaluated',
  REPORT_GENERATED: 'Report ready',
};

/** Assessment-kind badge (shared with Question History). */
export const TYPE_LABEL: Record<string, string> = {
  debugging: 'Debugging',
  coding: 'Coding',
};
export const TYPE_PILL: Record<string, string> = {
  debugging: 'pill pill-warn',
  coding: 'pill pill-accent',
};

export default function Dashboard() {
  const navigate = useNavigate();
  const [items, setItems] = useState<AssessmentSummary[] | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    api
      .listAssessments()
      .then(setItems)
      .catch((e) => setError(e));
  }, []);

  const active = items?.find((a) =>
    ['READY', 'IN_PROGRESS', 'EVALUATED', 'GENERATING_QUESTION'].includes(a.status),
  );

  // Derived progress metrics — computed from the assessment list already
  // fetched above; nothing is invented and no extra request is made.
  const completed =
    items?.filter((a) => ['EVALUATED', 'REPORT_GENERATED'].includes(a.status)) ?? [];
  const avgScore = completed.length
    ? Math.round(completed.reduce((s, a) => s + (a.score ?? 0), 0) / completed.length)
    : null;
  const timed = completed.filter((a) => a.timeUsedS != null);
  const avgTimeS = timed.length
    ? timed.reduce((s, a) => s + (a.timeUsedS ?? 0), 0) / timed.length
    : null;
  const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const streak = (() => {
    if (!completed.length) return 0;
    const days = new Set(
      completed.map((a) => dayKey(new Date(a.submittedAt ?? a.createdAt))),
    );
    const cur = new Date();
    if (!days.has(dayKey(cur))) cur.setDate(cur.getDate() - 1); // today may be empty yet
    let s = 0;
    while (days.has(dayKey(cur))) {
      s++;
      cur.setDate(cur.getDate() - 1);
    }
    return s;
  })();
  const fmtDur = (s: number) => `${Math.round(s / 60)}m ${Math.round(s % 60)}s`;

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 260 }}>
          <h1 className="page-title">Assessments</h1>
          <p className="page-sub">
            Practice with generated C++17 debugging and coding challenges. Hidden tests stay sealed
            until you submit.
          </p>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => navigate('/app/new')}>
          New assessment
        </button>
      </div>

      <ErrorNote error={error} />

      {items !== null && items.length > 0 && (
        <div className="stat-row">
          <div className="stat-chip">
            <span className="stat-value">{completed.length}</span>
            <span className="stat-label">Completed</span>
          </div>
          <div className="stat-chip">
            <span className="stat-value">{avgScore != null ? avgScore : '—'}</span>
            <span className="stat-label">Avg score /100</span>
          </div>
          <div className="stat-chip">
            <span className="stat-value">{avgTimeS != null ? fmtDur(avgTimeS) : '—'}</span>
            <span className="stat-label">Avg time</span>
          </div>
          <div className="stat-chip">
            <span className="stat-value">{streak}</span>
            <span className="stat-label">Day streak</span>
          </div>
        </div>
      )}

      {active && (
        <div className="card" style={{ marginBottom: 24, borderColor: 'var(--accent)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <span className="pill pill-accent">
              <span className="dot" aria-hidden="true" />
              {STATUS_LABEL[active.status] ?? active.status}
            </span>
            <span className={TYPE_PILL[active.type] ?? 'pill'}>
              {TYPE_LABEL[active.type] ?? active.type}
            </span>
            <strong>{active.title ?? 'Question generation in progress…'}</strong>
            <span className="muted" style={{ fontSize: 'var(--text-sm)' }}>
              {active.topic} · {active.difficulty}
            </span>
            <div style={{ flex: 1 }} />
            <Link to={`/app/assessment/${active.id}`} className="btn btn-secondary">
              {active.status === 'EVALUATED' ? 'Review evaluation' : 'Resume'}
            </Link>
          </div>
        </div>
      )}

      {items === null && !error && (
        <div className="card muted">Loading history…</div>
      )}

      {items !== null && items.length === 0 && (
        <div className="card empty-state">
          <div className="empty-title">No assessments yet</div>
          <p>Run your first assessment to see it here.</p>
          <button type="button" className="btn btn-primary" onClick={() => navigate('/app/new')}>
            New assessment
          </button>
        </div>
      )}

      {items !== null && items.length > 0 && (
        <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
          <table className="table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Question</th>
                <th>Type</th>
                <th>Topic</th>
                <th>Difficulty</th>
                <th>Status</th>
                <th>Score</th>
                <th>Time used</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {items.map((a) => (
                <tr key={a.id}>
                  <td className="muted" style={{ whiteSpace: 'nowrap' }}>
                    {new Date(a.createdAt).toLocaleDateString()}{' '}
                    {new Date(a.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </td>
                  <td style={{ maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {a.title ?? '—'}
                  </td>
                  <td>
                    <span className={TYPE_PILL[a.type] ?? 'pill'}>
                      {TYPE_LABEL[a.type] ?? a.type}
                    </span>
                  </td>
                  <td>{a.topic}</td>
                  <td>{a.difficulty}</td>
                  <td>
                    <span className={STATUS_PILL[a.status] ?? 'pill'}>
                      {STATUS_LABEL[a.status] ?? a.status}
                    </span>
                  </td>
                  <td className="mono">{a.score != null ? `${a.score}/100` : '—'}</td>
                  <td className="mono">
                    {a.timeUsedS != null ? `${Math.round(a.timeUsedS / 60)}m ${Math.round(a.timeUsedS % 60)}s` : '—'}
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <Link
                        to={
                          ['EVALUATED', 'REPORT_GENERATED'].includes(a.status)
                            ? `/app/results/${a.id}`
                            : `/app/assessment/${a.id}`
                        }
                        className="btn btn-sm btn-secondary"
                      >
                        {['EVALUATED', 'REPORT_GENERATED'].includes(a.status)
                          ? 'View results'
                          : 'Resume'}
                      </Link>
                      {a.status === 'REPORT_GENERATED' && (
                        <a className="btn btn-sm btn-ghost" href={api.reportUrl(a.id)} download>
                          Download report
                        </a>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

