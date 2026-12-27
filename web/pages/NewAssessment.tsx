import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { DEFAULT_CONFIG } from '@shared/types';
import type { AssessmentConfig, Difficulty } from '@shared/types';
import { ErrorNote } from '../App';

/**
 * Numeric field that accepts free typing and only commits valid values;
 * clamps to [min, max] on blur so every intermediate keystroke is typable.
 */
function NumberField({
  id,
  label,
  min,
  max,
  value,
  onChange,
  hint,
}: {
  id: string;
  label: string;
  min: number;
  max: number;
  value: number;
  onChange: (n: number) => void;
  hint?: string;
}) {
  const [raw, setRaw] = useState(String(value));
  useEffect(() => {
    setRaw(String(value));
  }, [value]);
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        className="input"
        type="number"
        min={min}
        max={max}
        value={raw}
        onChange={(e) => {
          setRaw(e.target.value);
          const n = parseInt(e.target.value, 10);
          if (Number.isFinite(n) && n >= min && n <= max) onChange(n);
        }}
        onBlur={() => {
          const n = parseInt(raw, 10);
          const c = Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : min;
          setRaw(String(c));
          onChange(c);
        }}
      />
      {hint && <span className="hint">{hint}</span>}
    </div>
  );
}

export default function NewAssessment() {
  const navigate = useNavigate();
  const [topics, setTopics] = useState<Record<string, string[]> | null>(null);
  const [topicsFailed, setTopicsFailed] = useState(false);
  const [config, setConfig] = useState<AssessmentConfig>({ ...DEFAULT_CONFIG });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    api
      .topics()
      .then(setTopics)
      .catch(() => setTopicsFailed(true));
    // Pre-select the AI-assistance and educational-reveal toggles from the
    // defaults configured in Settings (still editable here per assessment).
    api
      .getSettings()
      .then((s) => {
        setConfig((c) => ({
          ...c,
          aiAssistanceEnabled: s.app.defaultAiAssistance,
          revealHiddenAfter: s.app.defaultRevealHiddenAfter,
        }));
      })
      .catch(() => {
        /* keep the DEFAULT_CONFIG values if settings cannot be loaded */
      });
  }, []);

  const set = <K extends keyof AssessmentConfig>(key: K, value: AssessmentConfig[K]) =>
    setConfig((c) => ({ ...c, [key]: value }));

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const { id } = await api.createAssessment(config);
      navigate(`/app/assessment/${id}`);
    } catch (err) {
      setError(err);
      setSubmitting(false);
    }
  };

  return (
    <div style={{ maxWidth: 640, margin: '0 auto' }}>
      <h1 className="page-title">New assessment</h1>
      <p className="page-sub">
        Configure the challenge, then the platform generates a question with your LLM server and
        validates it in the sandbox before it becomes playable.
      </p>

      <ErrorNote error={error} />

      <form onSubmit={onSubmit}>
        <div className="card" style={{ marginBottom: 16 }}>
          <div className="section-title" style={{ marginTop: 0 }}>
            Challenge
          </div>

          <div className="form-grid">
            <div className="field">
              <span className="field-label" id="difficulty-label">
                Difficulty
              </span>
              <div className="segmented" role="group" aria-labelledby="difficulty-label">
                {(['Easy', 'Medium', 'Hard'] as Difficulty[]).map((d) => (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={config.difficulty === d}
                    onClick={() => set('difficulty', d)}
                  >
                    {d}
                  </button>
                ))}
              </div>
              <span className="hint">
                {config.difficulty === 'Easy'
                  ? 'One small logical bug in straightforward code.'
                  : config.difficulty === 'Medium'
                    ? 'Interacting bugs in intermediate techniques (hash maps, two pointers, recursion…).'
                    : 'Subtle bugs in non-trivial code (graphs, DP, complex state).'}
              </span>
            </div>

            <div className="field">
              <label htmlFor="topic">Topic</label>
              <select
                id="topic"
                className="select"
                value={config.topic}
                onChange={(e) => set('topic', e.target.value)}
              >
                <option value="mixed">Mixed (random from the whole bank)</option>
                {topics &&
                  Object.entries(topics).map(([level, list]) => (
                    <optgroup key={level} label={`Level ${level}`}>
                      {list.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                {topics == null && !topicsFailed && <option value="mixed">Mixed (loading…)</option>}
                {topicsFailed && <option value="mixed">Mixed</option>}
              </select>
              <span className="hint">
                Language: C++17 (stdin/stdout console program).{' '}
                {topicsFailed
                  ? 'Topic bank unavailable — mixed topics only.'
                  : 'More topics can be added to the bank later.'}
              </span>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
              <NumberField
                id="visible"
                label="Visible test cases"
                min={1}
                max={10}
                value={config.visibleCount}
                onChange={(n) => set('visibleCount', n)}
                hint="Run as often as you like during the assessment."
              />
              <NumberField
                id="hidden"
                label="Hidden test cases"
                min={5}
                max={10}
                value={config.hiddenCount}
                onChange={(n) => set('hiddenCount', n)}
                hint="Sealed until you submit. Executed only after submission."
              />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
              <NumberField
                id="duration"
                label="Duration (minutes)"
                min={5}
                max={120}
                value={config.durationMin}
                onChange={(n) => set('durationMin', n)}
                hint="When time expires, your latest saved code is auto-submitted."
              />
              <NumberField
                id="attempts"
                label="Max submission attempts"
                min={1}
                max={5}
                value={config.maxAttempts}
                onChange={(n) => set('maxAttempts', n)}
                hint="With more than 1, you can revise and resubmit before time runs out."
              />
            </div>
          </div>
        </div>

        <div className="card" style={{ marginBottom: 16 }}>
          <div className="section-title" style={{ marginTop: 0 }}>
            Assistance
          </div>
          <div className="toggle-row">
            <div>
              <div className="toggle-label">Hints</div>
              <div className="hint">Three progressive hints. Each one costs points (default −5).</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={config.hintsEnabled}
              aria-label="Enable hints"
              className="switch"
              onClick={() => set('hintsEnabled', !config.hintsEnabled)}
            />
          </div>
          <div className="toggle-row">
            <div>
              <div className="toggle-label">AI assistance</div>
              <div className="hint">
                Gives the candidate a read-only AI assistant in the workbench. It answers syntax
                and C++ concept questions and explains what code does, but it will never help them
                reason toward the bug, identify it, solve the problem, or write the fix — finding
                it is the candidate's job. Usage is recorded in the report.
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={config.aiAssistanceEnabled}
              aria-label="Enable AI assistance"
              className="switch"
              onClick={() => set('aiAssistanceEnabled', !config.aiAssistanceEnabled)}
            />
          </div>
          <div className="toggle-row">
            <div>
              <div className="toggle-label">Educational reveal in report</div>
              <div className="hint">
                Include hidden test inputs/outputs in the Markdown report appendix after the
                assessment (for study, not for the evaluator prompt).
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={config.revealHiddenAfter}
              aria-label="Enable educational reveal"
              className="switch"
              onClick={() => set('revealHiddenAfter', !config.revealHiddenAfter)}
            />
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button type="button" className="btn btn-secondary" onClick={() => navigate('/app')}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting ? 'Starting…' : 'Generate question'}
          </button>
        </div>
      </form>
    </div>
  );
}
