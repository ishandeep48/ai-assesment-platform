import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import {
  LayoutDashboard,
  // Sparkles, // Practice panel (commented out below)
  Bug,
  // Code2, // Coding Assessments panel (commented out below)
  History,
  BarChart3,
  Settings as SettingsIcon,
  ChevronLeft,
  ChevronRight,
  Sun,
  Moon,
  ShieldCheck,
  ShieldAlert,
  ShieldQuestion,
} from 'lucide-react';
import { api, type SandboxStatusView } from './api';
import type { VisibleTestResult } from '@shared/types';
import Dashboard from './pages/Dashboard';
import NewAssessment from './pages/NewAssessment';
import Workbench from './pages/Workbench';
import Results from './pages/Results';
import QuestionHistory from './pages/QuestionHistory';
import Performance from './pages/Performance';
import Settings from './pages/Settings';

// ---------- shared components ----------

export function ThemeToggle() {
  const [theme, setTheme] = useState<'light' | 'dark'>(
    () => (document.documentElement.dataset.theme as 'light' | 'dark') || 'dark',
  );
  const toggle = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.dataset.theme = next;
    localStorage.setItem('dap-theme', next);
  };
  return (
    <button
      type="button"
      className="icon-btn"
      onClick={toggle}
      aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
      title={theme === 'dark' ? 'Light theme' : 'Dark theme'}
    >
      {theme === 'dark' ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />}
    </button>
  );
}

export function SandboxChip() {
  const [status, setStatus] = useState<SandboxStatusView | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    api
      .sandboxStatus()
      .then(setStatus)
      .catch(() => setFailed(true));
  }, []);
  if (!status) {
    // Unknown is not failed: show a neutral pill once we know the fetch failed.
    if (!failed) return null;
    return (
      <span
        className="pill"
        role="img"
        aria-label="Sandbox status unknown"
        title="Sandbox status could not be loaded"
      >
        <ShieldQuestion size={13} aria-hidden="true" />
        <span className="chip-text" aria-hidden="true">
          sandbox ?
        </span>
      </span>
    );
  }
  const tier = status.tier;
  const cls =
    tier === 'strong' || tier === 'moderate' ? 'pill pill-accent' : tier === 'weak' ? 'pill pill-warn' : 'pill pill-danger';
  const label =
    tier == null
      ? 'No sandbox'
      : tier === 'weak'
        ? 'Insecure sandbox'
        : `${status.active} sandbox`;
  const Icon = tier === 'weak' || tier == null ? ShieldAlert : ShieldCheck;
  return (
    <span
      className={cls}
      role="img"
      aria-label={label}
      title={status.description || status.lastError || 'Code execution sandbox unavailable'}
    >
      <Icon size={13} aria-hidden="true" />
      <span className="chip-text" aria-hidden="true">
        {label}
      </span>
    </span>
  );
}

export function TestStrip({ results }: { results: VisibleTestResult[] }) {
  const passed = results.filter((r) => r.passed).length;
  return (
    <span
      className="test-strip"
      role="img"
      aria-label={`${passed} of ${results.length} tests passed`}
    >
      {results.map((r) => (
        <span key={r.testId} className={`test-chip ${r.passed ? 'pass' : 'fail'}`} />
      ))}
 </span>
  );
}

export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  onConfirm,
  onCancel,
  danger,
}: {
  open: boolean;
  title: string;
  body: React.ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  danger?: boolean;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    // Remember the trigger so focus can be restored on close.
    const previous = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
        return;
      }
      if (e.key !== 'Tab') return;
      // Focus trap: cycle within the dialog.
      const root = dialogRef.current;
      if (!root) return;
      const focusables = Array.from(
        root.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => !el.hasAttribute('disabled'));
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !root.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      previous?.focus?.();
    };
  }, [open, onCancel]);

  if (!open) return null;
  return (
    <div
      className="dialog-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div className="dialog" ref={dialogRef} role="alertdialog" aria-modal="true" aria-label={title}>
        <h3>{title}</h3>
        <div className="dialog-body">{body}</div>
        <div className="dialog-actions">
          <button type="button" className="btn btn-secondary" onClick={onCancel} autoFocus>
            Cancel
          </button>
          <button
            type="button"
            className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  const e = error as { message?: string; details?: string[]; instructions?: string };
  return (
    <div className="banner banner-danger" role="alert">
      <div className="banner-body">
        <div className="banner-title">Something went wrong</div>
        <div>{e?.message ?? String(error)}</div>
        {e?.details && e.details.length > 0 && (
          <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
            {e.details.map((d, i) => (
              <li key={i}>{d}</li>
            ))}
          </ul>
        )}
        {e?.instructions && <div style={{ marginTop: 4 }}>{e.instructions}</div>}
      </div>
    </div>
  );
}

// ---------- sidebar ----------

const NAV: { to?: string; end?: boolean; label: string; icon: typeof Bug; soon?: boolean }[] = [
  { to: '/', end: true, label: 'Dashboard', icon: LayoutDashboard },
  // Unimplemented panels — commented out on request. Uncomment these (and the
  // matching icon imports above) to bring them back once they have pages.
  // { label: 'Practice', icon: Sparkles, soon: true },
  { to: '/new', label: 'Debugging Assessments', icon: Bug },
  // { label: 'Coding Assessments', icon: Code2, soon: true },
  { to: '/history', label: 'Question History', icon: History },
  { to: '/analytics', label: 'Performance', icon: BarChart3 },
  { to: '/settings', label: 'Settings', icon: SettingsIcon },
];

function Sidebar() {
  const [collapsed, setCollapsed] = useState(
    () => localStorage.getItem('dap-sidebar-collapsed') === '1',
  );
  useEffect(() => {
    localStorage.setItem('dap-sidebar-collapsed', collapsed ? '1' : '0');
  }, [collapsed]);

  return (
    <aside className={`sidebar${collapsed ? ' collapsed' : ''}`}>
      <div className="sidebar-head">
        <Link to="/" className="brand" aria-label="Debugging Assessment Platform — home">
          <span className="brand-mark" aria-hidden="true">
            <Bug size={16} strokeWidth={2.2} />
          </span>
          {!collapsed && (
            <span className="brand-text">
              Debugging<span className="brand-sub">Assessment</span>
            </span>
          )}
        </Link>
        <button
          type="button"
          className="icon-btn sidebar-collapse"
          onClick={() => setCollapsed((c) => !c)}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-expanded={!collapsed}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          {collapsed ? <ChevronRight size={15} /> : <ChevronLeft size={15} />}
        </button>
      </div>

      <nav className="sidebar-nav" aria-label="Main">
        {NAV.map((item) =>
          item.soon ? (
            <span
              key={item.label}
              className="side-item is-soon"
              title={`${item.label} — not part of this build yet`}
              aria-disabled="true"
            >
              <item.icon className="side-icon" size={17} strokeWidth={1.9} aria-hidden="true" />
              {!collapsed && (
                <>
                  <span className="side-label">{item.label}</span>
                  <span className="soon-badge">soon</span>
                </>
              )}
            </span>
          ) : (
            <NavLink
              key={item.label}
              to={item.to!}
              end={item.end}
              className={({ isActive }) => `side-item${isActive ? ' active' : ''}`}
              title={collapsed ? item.label : undefined}
            >
              <item.icon className="side-icon" size={17} strokeWidth={1.9} aria-hidden="true" />
              {!collapsed && <span className="side-label">{item.label}</span>}
            </NavLink>
          ),
        )}
      </nav>

      <div className="sidebar-foot">
        <SandboxChip />
        <ThemeToggle />
      </div>
    </aside>
  );
}

// ---------- shell ----------

export default function App() {
  const location = useLocation();
  const fullBleed = location.pathname.startsWith('/assessment/');
  return (
    <>
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      <div className="app-shell">
        <Sidebar />
        <main className={`main${fullBleed ? ' full-bleed' : ''}`} id="main-content">
          <div className="page-enter" key={location.pathname}>
            <Routes>
              <Route path="/" element={<Dashboard />} />
              <Route path="/new" element={<NewAssessment />} />
              <Route path="/assessment/:id" element={<Workbench />} />
              <Route path="/results/:id" element={<Results />} />
              <Route path="/history" element={<QuestionHistory />} />
              <Route path="/analytics" element={<Performance />} />
              <Route path="/settings" element={<Settings />} />
            </Routes>
          </div>
        </main>
      </div>
    </>
  );
}