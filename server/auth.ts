import { scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { getDb, queryOne } from './db.js';

/**
 * Authentication + session management.
 *
 * - Passwords are hashed with Node's built-in scrypt (memory-hard, no native
 *   dependency). The encoded form is `scrypt$<saltHex>$<hashHex>`; verification
 *   uses a timing-safe compare.
 * - Sessions are opaque random tokens stored server-side in the `sessions`
 *   table and delivered via an httpOnly + SameSite=Lax cookie. They are
 *   revocable (delete the row) and never exposed to page scripts.
 * - The FIRST account registered on a database becomes `admin` and adopts any
 *   legacy (user_id IS NULL) assessments, so pre-auth data is never orphaned.
 */

export const SESSION_COOKIE = 'dap_session';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export class AuthError extends Error {}

export interface AuthUser {
  userId: string;
  username: string;
  displayName: string;
  role: 'admin' | 'user';
}

export interface PublicUser {
  id: string;
  username: string;
  displayName: string;
  role: 'admin' | 'user';
  createdAt: number;
}

interface UserRow {
  id: string;
  username: string;
  display_name: string;
  role: string;
  created_at: number;
}

function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role === 'admin' ? 'admin' : 'user',
    createdAt: Number(row.created_at),
  };
}

// --- password hashing --------------------------------------------------------

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verifyPassword(password: string, encoded: string): boolean {
  const parts = encoded.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt' || !parts[1] || !parts[2]) return false;
  let expected: Buffer;
  let salt: Buffer;
  try {
    expected = Buffer.from(parts[2], 'hex');
    salt = Buffer.from(parts[1], 'hex');
  } catch {
    return false;
  }
  if (expected.length === 0) return false;
  const actual = scryptSync(password, salt, expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// --- users -------------------------------------------------------------------

export function userCount(): number {
  const row = queryOne<{ n: number | bigint }>('SELECT COUNT(*) AS n FROM users');
  return Number(row?.n ?? 0);
}

export function getUserById(id: string): PublicUser | undefined {
  const row = queryOne<UserRow>(
    'SELECT id, username, display_name, role, created_at FROM users WHERE id = ?',
    id,
  );
  return row ? toPublicUser(row) : undefined;
}

export function findUserByUsername(username: string): PublicUser | undefined {
  const row = queryOne<UserRow>(
    'SELECT id, username, display_name, role, created_at FROM users WHERE username = ?',
    username.trim().toLowerCase(),
  );
  return row ? toPublicUser(row) : undefined;
}

/**
 * Create a user. The first account on the database becomes admin and adopts
 * legacy assessments. Throws AuthError on invalid input or a duplicate name.
 */
export function registerUser(username: string, password: string, displayName?: string): PublicUser {
  const name = username.trim().toLowerCase();
  if (!/^[a-z0-9_.-]{3,32}$/.test(name)) {
    throw new AuthError('Username must be 3-32 characters: letters, numbers, dot, dash or underscore.');
  }
  if (typeof password !== 'string' || password.length < 8) {
    throw new AuthError('Password must be at least 8 characters.');
  }
  const display = (displayName ?? '').trim().slice(0, 80) || name;
  const db = getDb();
  const isFirst = userCount() === 0;
  const id = `u_${randomBytes(12).toString('hex')}`;
  const role = isFirst ? 'admin' : 'user';
  try {
    db.prepare(
      'INSERT INTO users (id, username, password_hash, display_name, role, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(id, name, hashPassword(password), display, role, Date.now());
  } catch (e) {
    if (e instanceof Error && /UNIQUE/i.test(e.message)) {
      throw new AuthError('That username is already taken.');
    }
    throw e;
  }
  if (isFirst) {
    // Adopt any pre-auth (legacy) assessments into the first admin's account.
    db.prepare('UPDATE assessments SET user_id = ? WHERE user_id IS NULL').run(id);
  }
  return { id, username: name, displayName: display, role, createdAt: Date.now() };
}

/** Verify credentials. Returns the public user or null (never reveals which). */
export function authenticate(username: string, password: string): PublicUser | null {
  const row = queryOne<UserRow & { password_hash: string }>(
    'SELECT id, username, display_name, role, created_at, password_hash FROM users WHERE username = ?',
    username.trim().toLowerCase(),
  );
  if (!row) return null;
  if (!verifyPassword(password, row.password_hash)) return null;
  return toPublicUser(row);
}

export function updateDisplayName(userId: string, displayName: string): PublicUser | null {
  const name = displayName.trim().slice(0, 80);
  getDb().prepare('UPDATE users SET display_name = ? WHERE id = ?').run(name || userId, userId);
  return getUserById(userId) ?? null;
}

// --- sessions ----------------------------------------------------------------

export function createSession(userId: string): { token: string; expiresAt: number } {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = Date.now() + SESSION_TTL_MS;
  getDb()
    .prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(token, userId, Date.now(), expiresAt);
  return { token, expiresAt };
}

export function getSessionUser(token: string): AuthUser | null {
  const row = queryOne<{
    user_id: string;
    expires_at: number;
    username: string;
    display_name: string;
    role: string;
  }>(
    `SELECT s.user_id, s.expires_at, u.username, u.display_name, u.role
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token = ?`,
    token,
  );
  if (!row) return null;
  if (Number(row.expires_at) < Date.now()) {
    deleteSession(token);
    return null;
  }
  return {
    userId: row.user_id,
    username: row.username,
    displayName: row.display_name,
    role: row.role === 'admin' ? 'admin' : 'user',
  };
}

export function deleteSession(token: string): void {
  getDb().prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

/** Drop expired sessions. Safe to call opportunistically. */
export function pruneExpiredSessions(): void {
  try {
    getDb().prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  } catch {
    /* non-fatal */
  }
}