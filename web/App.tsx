import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  LayoutDashboard,
  // Sparkles, // Practice panel (commented out below)
  Code,
  // Code2, // Coding Assessments panel (commented out below)
  History,
  BarChart3,
  Settings as SettingsIcon,
  SquarePen,
  User,
  type LucideIcon,
} from 'lucide-react';
import { ThemeToggle, SandboxChip } from './chrome';
import { AuthProvider, useAuth } from './auth';
import type { VisibleTestResult } from '@shared/types';
import Dashboard from './pages/Dashboard';
import Landing from './pages/Landing';
import Login from './pages/Login';
import Register from './pages/Register';
import NewAssessment from './pages/NewAssessment';
import Workbench from './pages/Workbench';
import Results from './pages/Results';
import QuestionHistory from './pages/QuestionHistory';
import Performance from './pages/Performance';
import Profile from './pages/Profile';
import Settings from './pages/Settings';

// ---------- shared components ----------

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

const NAV: { to: string; end?: boolean; label: string; icon: LucideIcon }[] = [
  { to: '/app', end: true, label: 'Dashboard', icon: LayoutDashboard },
  // Unimplemented panels — commented out on request. Uncomment these (and the
  // matching icon imports above) to bring them back once they have pages.
  // { label: 'Practice', icon: Sparkles, soon: true },
  { to: '/app/new', label: 'New Assessment', icon: SquarePen },
  // { label: 'Coding Assessments', icon: Code2, soon: true },
  { to: '/app/history', label: 'Question History', icon: History },
  { to: '/app/analytics', label: 'Performance', icon: BarChart3 },
  { to: '/app/profile', label: 'Profile', icon: User },
  { to: '/app/settings', label: 'Settings', icon: SettingsIcon },
];

function TopNav() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  // Instance configuration (Settings) is admin-only; everyone else gets Profile.
  const items = NAV.filter((item) => item.to !== '/app/settings' || user?.role === 'admin');
  return (
    <header className="topnav">
      <div className="topnav-inner">
        <Link to="/" className="brand" aria-label="AI-Assisted Assessment Platform — home">
          <span className="brand-mark" aria-hidden="true">
            <Code size={16} strokeWidth={2.2} />
          </span>
          <span className="brand-text">
            AI-Assisted<span className="brand-sub">Assessment</span>
          </span>
        </Link>

        <nav className="topnav-nav" aria-label="Main">
          {items.map((item) => (
            <NavLink
              key={item.label}
              to={item.to}
              end={item.end}
              className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}
            >
              <item.icon className="nav-icon" size={16} strokeWidth={1.9} aria-hidden="true" />
              <span className="nav-label">{item.label}</span>
            </NavLink>
          ))}
        </nav>

        <div className="topnav-actions">
          <SandboxChip />
          <ThemeToggle />
          {user && (
            <>
              <NavLink
                to="/app/profile"
                className="nav-item user-chip"
                title={`Signed in as ${user.username}`}
              >
                <User className="nav-icon" size={16} strokeWidth={1.9} aria-hidden="true" />
                <span className="nav-label">{user.displayName || user.username}</span>
              </NavLink>
              <button
                type="button"
                className="btn btn-sm btn-secondary"
                onClick={async () => {
                  await logout();
                  navigate('/login');
                }}
              >
                Log out
              </button>
            </>
          )}
        </div>
      </div>
    </header>
  );
}

// ---------- shell ----------

function Shell({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  const fullBleed = location.pathname.startsWith('/app/assessment/');
  return (
    <div className="app-shell">
      <TopNav />
      <main className={`main${fullBleed ? ' full-bleed' : ''}`} id="main-content">
        <div className="page-enter" key={location.pathname}>
          {children}
        </div>
      </main>
    </div>
  );
}

/** Legacy pre-router paths — keep old bookmarks and links alive. */
function Legacy({ section }: { section: string }) {
  const params = useParams();
  const suffix = params.id ? `/${params.id}` : '';
  return <Navigate to={`/app/${section}${suffix}`} replace />;
}

/** Gate for every /app route: wait for the session, bounce to /login if absent. */
function AppRoute({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) {
    return (
      <div className="app-shell">
        <TopNav />
        <main className="main" id="main-content">
          <div className="muted" style={{ padding: 32 }}>
            Loading…
          </div>
        </main>
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return <Shell>{children}</Shell>;
}

/** Instance configuration (LLM, scoring, sandbox) is admin-only. */
function AdminOnly({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  if (user && user.role !== 'admin') return <Navigate to="/app" replace />;
  return <>{children}</>;
}

export default function App() {
  return (
    <AuthProvider>
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/login" element={<Login />} />
        <Route path="/register" element={<Register />} />
        <Route
          path="/app"
          element={
            <AppRoute>
              <Dashboard />
            </AppRoute>
          }
        />
        <Route
          path="/app/new"
          element={
            <AppRoute>
              <NewAssessment />
            </AppRoute>
          }
        />
        <Route
          path="/app/assessment/:id"
          element={
            <AppRoute>
              <Workbench />
            </AppRoute>
          }
        />
        <Route
          path="/app/results/:id"
          element={
            <AppRoute>
              <Results />
            </AppRoute>
          }
        />
        <Route
          path="/app/history"
          element={
            <AppRoute>
              <QuestionHistory />
            </AppRoute>
          }
        />
        <Route
          path="/app/analytics"
          element={
            <AppRoute>
              <Performance />
            </AppRoute>
          }
        />
        <Route
          path="/app/profile"
          element={
            <AppRoute>
              <Profile />
            </AppRoute>
          }
        />
        <Route
          path="/app/settings"
          element={
            <AppRoute>
              <AdminOnly>
                <Settings />
              </AdminOnly>
            </AppRoute>
          }
        />
        {/* legacy redirects */}
        <Route path="/new" element={<Legacy section="new" />} />
        <Route path="/history" element={<Legacy section="history" />} />
        <Route path="/analytics" element={<Legacy section="analytics" />} />
        <Route path="/settings" element={<Legacy section="settings" />} />
        <Route path="/assessment/:id" element={<Legacy section="assessment" />} />
        <Route path="/results/:id" element={<Legacy section="results" />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AuthProvider>
  );
}
