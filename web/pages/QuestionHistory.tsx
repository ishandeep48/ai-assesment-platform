import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Search } from 'lucide-react';
import { api } from '../api';
import type { AssessmentSummary } from '@shared/types';
import { ErrorNote } from '../App';
import { STATUS_PILL, STATUS_LABEL, TYPE_LABEL, TYPE_PILL } from './Dashboard';

const DIFFICULTIES = ['Easy', 'Medium', 'Hard'] as const;

const ALL_STATUSES: AssessmentSummary['status'][] = [
  'IDLE',
  'GENERATING_QUESTION',
  'CANCELLED',
  'READY',
  'IN_PROGRESS',
  'SUBMITTED',
  'RUNNING_HIDDEN_TESTS',
  'EVALUATED',
  'REPORT_GENERATED',
];

function fmtDur(s: number): string {
  return `${Math.round(s / 60)}m ${Math.round(s % 60)}s`;
}

export default function QuestionHistory() {
  const navigate = useNavigate();
  const [items, setItems] = useState<AssessmentSummary[] | null>(null);
  const [error, setError] = useState<unknown>(null);

  // Client-side filters over the archive.
  const [query, setQuery] = useState('');
  const [type, setType] = useState<string>('all');
  const [difficulty, setDifficulty] = useState<string>('all');
  const [status, setStatus] = useState<string>('all');

  useEffect(() => {
    api
      .listAssessments()
      .then(setItems)
      .catch((e) => setError(e));
  }, []);

  // The archive: only assessments that actually produced a question.
  const archive = useMemo(
    () => (items ?? []).filter((a) => a.title != null),
    [items],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return archive.filter((a) => {
      if (type !== 'all' && a.type !== type) return false;
      if (difficulty !== 'all' && a.difficulty !== difficulty) return false;
      if (status !== 'all' && a.status !== status) return false;
      if (q && !a.title!.toLowerCase().includes(q) && !a.topic.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [archive, query, type, difficulty, status]);

  const hasFilters =
    query.trim() !== '' || type !== 'all' || difficulty !== 'all' || status !== 'all';

  return (
    <div>
      <h1 className="page-title">Question History</h1>
      <p className="page-sub">
        Every generated challenge (debugging or coding), with the result you scored on it. Filter by
        text, type, difficulty or status.
      </p>

      <ErrorNote error={error} />

      {items !== null && archive.length === 0 && (
        <div className="card empty-state">
          <div className="empty-title">No questions generated yet</div>
          <p>Generated questions will be archived here once they have been created.</p>
          <button type="button" className="btn btn-primary" onClick={() => navigate('/app/new')}>
            New assessment
          </button>
        </div>
      )}

      {items !== null && archive.length > 0 && (
        <>
          <div className="filter-bar" role="search">
            <div className="filter-search">
              <Search size={15} aria-hidden="true" className="filter-icon" />
              <input
                type="search"
                className="input"
                placeholder="Search title or topic…"
                aria-label="Search questions"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <select
              className="input select"
              aria-label="Filter by assessment type"
              value={type}
              onChange={(e) => setType(e.target.value)}
            >
              <option value="all">All types</option>
              <option value="debugging">Debugging</option>
              <option value="coding">Coding</option>
            </select>
            <select
              className="input select"
              aria-label="Filter by difficulty"
              value={difficulty}
              onChange={(e) => setDifficulty(e.target.value)}
            >
              <option value="all">All difficulties</option>
              {DIFFICULTIES.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
            <select
              className="input select"
              aria-label="Filter by status"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            >
              <option value="all">All statuses</option>
              {ALL_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABEL[s] ?? s}
                </option>
              ))}
            </select>
            <span className="muted filter-count" aria-live="polite">
              {filtered.length} of {archive.length}
            </span>
            {hasFilters && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => {
                  setQuery('');
                  setType('all');
                  setDifficulty('all');
                  setStatus('all');
                }}
              >
                Clear
              </button>
            )}
          </div>

          {filtered.length === 0 ? (
            <div className="card empty-state">
              <div className="empty-title">No matches</div>
              <p>No generated questions match the current filters.</p>
            </div>
          ) : (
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
                  {filtered.map((a) => (
                    <tr key={a.id}>
                      <td className="muted" style={{ whiteSpace: 'nowrap' }}>
                        {new Date(a.createdAt).toLocaleDateString()}{' '}
                        {new Date(a.createdAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </td>
                      <td
                        style={{
                          maxWidth: 260,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {a.title}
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
                        {a.timeUsedS != null ? fmtDur(a.timeUsedS) : '—'}
                      </td>
                      <td>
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
                            : 'Open'}
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}