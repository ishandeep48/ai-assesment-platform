import { useEffect, useState } from 'react';
import { api } from '../api';
import type { AnalyticsView, AnalyticsTrendPoint, AnalyticsGroup } from '@shared/types';
import { ErrorNote } from '../App';

function fmtDur(s: number | null): string {
  if (s == null) return '—';
  return `${Math.round(s / 60)}m ${Math.round(s % 60)}s`;
}

/** Score-over-time line chart, hand-rolled SVG (no chart library). */
function TrendChart({ points }: { points: AnalyticsTrendPoint[] }) {
  const scored = points.filter((p) => p.score != null);
  if (scored.length === 0) {
    return <p className="muted">Complete an assessment to start building your trend.</p>;
  }
  const W = 640;
  const H = 190;
  const L = 36;
  const R = 12;
  const T = 12;
  const B = 26;
  const iw = W - L - R;
  const ih = H - T - B;
  const x = (i: number) => L + (scored.length === 1 ? iw / 2 : (i / (scored.length - 1)) * iw);
  const y = (s: number) => T + ih - (s / 100) * ih;
  const path = scored
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p.score!).toFixed(1)}`)
    .join(' ');
  const first = scored[0];
  const last = scored[scored.length - 1];

  return (
    <div className="trend-wrap">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="trend-svg"
        role="img"
        aria-label={`Score trend across ${scored.length} completed assessments, latest ${last.score} out of 100`}
      >
        {[0, 25, 50, 75, 100].map((g) => (
          <g key={g}>
            <line x1={L} x2={W - R} y1={y(g)} y2={y(g)} className="trend-grid" />
            <text x={L - 7} y={y(g) + 4} className="trend-axis" textAnchor="end">
              {g}
            </text>
          </g>
        ))}
        {scored.length > 1 && <path d={path} className="trend-line" />}
        {scored.map((p, i) => (
          <circle key={`${p.date}-${i}`} cx={x(i)} cy={y(p.score!)} r={3.5} className="trend-dot">
            <title>{`${p.date}: ${p.score}/100`}</title>
          </circle>
        ))}
        <text x={L} y={H - 8} className="trend-axis" textAnchor="start">
          {first.date}
        </text>
        <text x={W - R} y={H - 8} className="trend-axis" textAnchor="end">
          {last.date}
        </text>
      </svg>
    </div>
  );
}

/** Horizontal bar: value rendered against a max, with a text readout. */
function BarRow({
  label,
  value,
  max,
  readout,
}: {
  label: string;
  value: number;
  max: number;
  readout: string;
}) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return (
    <div className="bar-row">
      <span className="bar-label">{label}</span>
      <div
        className="bar-track"
        role="img"
        aria-label={`${label}: ${readout}`}
      >
        <div className="bar-fill" style={{ width: `${pct}%` }} />
      </div>
      <span className="bar-value mono">{readout}</span>
    </div>
  );
}

function GroupTable({ title, rows, keyLabel }: { title: string; rows: AnalyticsGroup[]; keyLabel: string }) {
  return (
    <div className="card">
      <h2 className="card-title">{title}</h2>
      {rows.length === 0 ? (
        <p className="muted">No completed assessments in this breakdown yet.</p>
      ) : (
        <table className="table table-compact">
          <thead>
            <tr>
              <th>{keyLabel}</th>
              <th>Completed</th>
              <th>Avg score</th>
              <th>Avg time</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((g) => (
              <tr key={g.key}>
                <td>{g.key}</td>
                <td className="mono">{g.count}</td>
                <td className="mono">{g.avgScore != null ? `${g.avgScore}/100` : '—'}</td>
                <td className="mono">{fmtDur(g.avgTimeS)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export default function Performance() {
  const [data, setData] = useState<AnalyticsView | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    api
      .analytics()
      .then(setData)
      .catch((e) => setError(e));
  }, []);

  return (
    <div>
      <h1 className="page-title">Performance Analysis</h1>
      <p className="page-sub">
        How you are doing across assessments — score trends, per-component averages and the
        edge-case categories you miss most.
      </p>

      <ErrorNote error={error} />

      {data === null && !error && <div className="card muted">Loading analytics…</div>}

      {data && (
        <>
          <div className="stat-row">
            <div className="stat-chip">
              <span className="stat-value">{data.summary.total}</span>
              <span className="stat-label">Assessments</span>
            </div>
            <div className="stat-chip">
              <span className="stat-value">{data.summary.completed}</span>
              <span className="stat-label">Completed</span>
            </div>
            <div className="stat-chip">
              <span className="stat-value">
                {Math.round(data.summary.completionRate * 100)}%
              </span>
              <span className="stat-label">Completion</span>
            </div>
            <div className="stat-chip">
              <span className="stat-value">{data.summary.avgScore != null ? data.summary.avgScore : '—'}</span>
              <span className="stat-label">Avg score /100</span>
            </div>
            <div className="stat-chip">
              <span className="stat-value">{data.summary.bestScore != null ? data.summary.bestScore : '—'}</span>
              <span className="stat-label">Best score</span>
            </div>
            <div className="stat-chip">
              <span className="stat-value">{fmtDur(data.summary.avgTimeS)}</span>
              <span className="stat-label">Avg time</span>
            </div>
            <div className="stat-chip">
              <span className="stat-value">{data.summary.streak}</span>
              <span className="stat-label">Day streak</span>
            </div>
          </div>

          <div className="card" style={{ marginBottom: 20 }}>
            <h2 className="card-title">Score trend</h2>
            <TrendChart points={data.trend} />
          </div>

          <div className="analytics-grid" style={{ marginBottom: 20 }}>
            <GroupTable title="By difficulty" rows={data.byDifficulty} keyLabel="Difficulty" />
            <GroupTable title="By topic" rows={data.byTopic} keyLabel="Topic" />
          </div>

          <div className="card" style={{ marginBottom: 20 }}>
            <h2 className="card-title">Average points per score component</h2>
            {data.componentAverages.length === 0 ? (
              <p className="muted">Complete an assessment to see component averages.</p>
            ) : (
              <div className="bar-list">
                {data.componentAverages.map((c) => (
                  <BarRow
                    key={c.name}
                    label={c.name}
                    value={c.avgPoints}
                    max={c.max}
                    readout={`${c.avgPoints} / ${c.max}`}
                  />
                ))}
              </div>
            )}
          </div>

          <div className="card" style={{ marginBottom: 20 }}>
            <h2 className="card-title">Most-missed hidden-test categories</h2>
            {data.missedCategories.length === 0 ? (
              <p className="muted">No hidden-test failures recorded yet.</p>
            ) : (
              <div className="bar-list">
                {data.missedCategories.map((m) => (
                  <BarRow
                    key={m.category}
                    label={m.category}
                    value={m.missed}
                    max={m.total}
                    readout={`${m.missed} / ${m.total} missed`}
                  />
                ))}
              </div>
            )}
          </div>

          <div className="stat-row">
            <div className="stat-chip">
              <span className="stat-value">{data.hintsUsed}</span>
              <span className="stat-label">Hints requested</span>
            </div>
            <div className="stat-chip">
              <span className="stat-value">{data.assistantTurns}</span>
              <span className="stat-label">Assistant turns</span>
            </div>
            <div className="stat-chip">
              <span className="stat-value">{data.assistantBlocked}</span>
              <span className="stat-label">Blocked assistant turns</span>
            </div>
            <div className="stat-chip">
              <span className="stat-value">
                {data.aiTokensUsed >= 1000
                  ? `${(data.aiTokensUsed / 1000).toFixed(1)}k`
                  : data.aiTokensUsed}
              </span>
              <span className="stat-label">AI tokens used</span>
            </div>
          </div>
        </>
      )}
    </div>
  );
}