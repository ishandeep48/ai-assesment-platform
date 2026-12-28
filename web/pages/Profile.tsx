import { useState } from 'react';
import { useAuth } from '../auth';
import { api } from '../api';

export default function Profile() {
  const { user, refresh } = useAuth();
  const [displayName, setDisplayName] = useState(user?.displayName ?? '');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  if (!user) return null;

  const saveName = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaved(false);
    try {
      await api.updateProfile(displayName);
      await refresh();
      setSaved(true);
    } finally {
      setSaving(false);
    }
  };

  const clearMyData = async () => {
    const ok = window.confirm(
      'Permanently delete all of YOUR assessments, test runs, code snapshots, scores and assistant chats? This cannot be undone. Your account and login stay.',
    );
    if (!ok) return;
    setClearing(true);
    try {
      const { deleted } = await api.clearAccountData();
      setMessage(`Cleared ${deleted} assessment${deleted === 1 ? '' : 's'}.`);
    } finally {
      setClearing(false);
    }
  };

  return (
    <div style={{ maxWidth: 640, margin: '0 auto' }}>
      <h1 style={{ marginBottom: 4 }}>Your profile</h1>
      <p className="muted" style={{ marginTop: 0 }}>
        Manage how you appear and what is stored under your account.
      </p>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="section-title" style={{ marginTop: 0 }}>Display name</div>
        <div className="field">
          <label htmlFor="displayName">Display name</label>
          <input
            id="displayName"
            className="input"
            value={displayName}
            onChange={(e) => {
              setDisplayName(e.target.value);
              setSaved(false);
            }}
            maxLength={80}
          />
          <span className="hint">Shown in the top bar. Defaults to your username.</span>
        </div>
        <button type="button" className="btn btn-primary" onClick={saveName} disabled={saving}>
          {saving ? 'Saving…' : 'Save name'}
        </button>
        {saved && (
          <span className="hint" role="status" style={{ marginLeft: 12 }}>
            Saved.
          </span>
        )}
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="section-title" style={{ marginTop: 0 }}>Account</div>
        <div className="kv-row">
          <span className="kv-key">Username</span>
          <span className="mono">{user.username}</span>
        </div>
        <div className="kv-row">
          <span className="kv-key">Role</span>
          <span>{user.role === 'admin' ? 'Admin' : 'User'}</span>
        </div>
        <div className="kv-row">
          <span className="kv-key">Member since</span>
          <span>{new Date(user.createdAt).toLocaleDateString()}</span>
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="section-title" style={{ marginTop: 0 }}>Your data</div>
        <p className="hint" style={{ marginTop: 0 }}>
          Permanently deletes every assessment, test run, code snapshot, score and assistant
          chat stored under your account. Your login and profile are kept.
        </p>
        <button type="button" className="btn btn-danger" onClick={clearMyData} disabled={clearing}>
          {clearing ? 'Clearing…' : 'Clear my data'}
        </button>
        {message && (
          <div className="banner banner-ok" role="status" style={{ marginTop: 12 }}>
            <div className="banner-body">{message}</div>
          </div>
        )}
      </div>
    </div>
  );
}