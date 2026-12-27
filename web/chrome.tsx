import { useEffect, useState } from 'react';
import { Sun, Moon, ShieldCheck, ShieldAlert, ShieldQuestion } from 'lucide-react';
import { api, type SandboxStatusView } from './api';

/**
 * Chrome shared by the app navbar and the landing page navbar. Kept out of
 * App.tsx so the landing route can reuse it without a circular import.
 */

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