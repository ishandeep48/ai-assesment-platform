import { Component, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Home, LayoutDashboard, RotateCcw } from 'lucide-react';

/**
 * System-wide error pages: the 404 page for unknown routes and the 500-class
 * crash page for uncaught client-side errors (the black-screen case). Both
 * stand alone — no navbar, no auth — and carry exactly one h1 each.
 */

function ErrorShell({ code, title, children }: { code: string; title: string; children: ReactNode }) {
  return (
    <div className="error-page">
      <div className="error-card">
        <span className="error-code mono" aria-hidden="true">
          {code}
        </span>
        <h1>{title}</h1>
        {children}
      </div>
    </div>
  );
}

export function NotFoundPage() {
  return (
    <ErrorShell code="404" title="Page not found">
      <p className="muted">
        That address doesn’t match any page. It may have been moved, or the link that brought you
        here is wrong.
      </p>
      <div className="error-actions">
        <Link className="btn btn-primary" to="/app">
          <LayoutDashboard size={15} aria-hidden="true" /> Go to dashboard
        </Link>
        <Link className="btn btn-secondary" to="/">
          <Home size={15} aria-hidden="true" /> Home
        </Link>
      </div>
    </ErrorShell>
  );
}

/** The 500-class page: an uncaught render error lands here instead of a blank screen. */
export function CrashPage({ error }: { error: Error | null }) {
  return (
    <ErrorShell code="500" title="Something went wrong">
      <p className="muted">
        The app hit an unexpected error and stopped rendering safely. Your assessments and saved
        code are untouched.
      </p>
      {error && (
        <details className="error-details">
          <summary>Technical details</summary>
          <pre className="mono">{error.message}</pre>
        </details>
      )}
      <div className="error-actions">
        <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
          <RotateCcw size={15} aria-hidden="true" /> Reload app
        </button>
        <Link className="btn btn-secondary" to="/app">
          <LayoutDashboard size={15} aria-hidden="true" /> Dashboard
        </Link>
      </div>
    </ErrorShell>
  );
}

interface BoundaryState {
  error: Error | null;
}

/** Last-resort boundary around the router: any uncaught render error shows CrashPage. */
export class ErrorBoundary extends Component<{ children: ReactNode }, BoundaryState> {
  state: BoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error('[app] uncaught render error:', error);
  }

  render() {
    if (this.state.error) return <CrashPage error={this.state.error} />;
    return this.props.children;
  }
}