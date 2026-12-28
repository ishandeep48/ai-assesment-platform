import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dap-auth-'));
process.env.DAP_DATA_DIR = tmpDir;

const { initDb, closeDb, getDb } = await import('../../server/db.js');
const auth = await import('../../server/auth.js');

initDb();

afterAll(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('auth — password hashing', () => {
  it('produces a salted scrypt hash that verifies correctly', () => {
    const hash = auth.hashPassword('correct horse battery staple');
    expect(hash).toMatch(/^scrypt\$[0-9a-f]+\$[0-9a-f]+$/);
    expect(auth.verifyPassword('correct horse battery staple', hash)).toBe(true);
    expect(auth.verifyPassword('wrong password', hash)).toBe(false);
  });

  it('salts: two hashes of the same password differ', () => {
    expect(auth.hashPassword('same')).not.toBe(auth.hashPassword('same'));
  });

  it('rejects malformed hashes without throwing', () => {
    expect(auth.verifyPassword('x', 'not-a-hash')).toBe(false);
    expect(auth.verifyPassword('x', 'scrypt$zz$zz')).toBe(false);
    expect(auth.verifyPassword('x', '')).toBe(false);
  });
});

describe('auth — user registration', () => {
  it('first user is admin, later users are plain users', () => {
    const alice = auth.registerUser('alice', 'password123', 'Alice');
    expect(alice.role).toBe('admin');
    const bob = auth.registerUser('bob', 'password123');
    expect(bob.role).toBe('user');
    expect(bob.displayName).toBe('bob'); // falls back to the username
  });

  it('normalises usernames to lowercase + rejects duplicates', () => {
    expect(auth.findUserByUsername('ALICE')?.id).toBeDefined();
    expect(() => auth.registerUser('alice', 'password123')).toThrow(/already taken/i);
  });

  it('rejects invalid usernames and short passwords', () => {
    expect(() => auth.registerUser('ab', 'password123')).toThrow(auth.AuthError);
    expect(() => auth.registerUser('bad name!', 'password123')).toThrow(auth.AuthError);
    expect(() => auth.registerUser('validuser', 'short')).toThrow(auth.AuthError);
  });
});

describe('auth — authentication + sessions', () => {
  it('authenticate verifies credentials and never reveals which part failed', () => {
    expect(auth.authenticate('alice', 'password123')?.username).toBe('alice');
    expect(auth.authenticate('alice', 'wrong')).toBeNull();
    expect(auth.authenticate('nobody', 'password123')).toBeNull();
  });

  it('sessions resolve to the user and can be deleted', () => {
    const carol = auth.registerUser('carol', 'password123');
    const { token } = auth.createSession(carol.id);
    expect(auth.getSessionUser(token)?.userId).toBe(carol.id);
    auth.deleteSession(token);
    expect(auth.getSessionUser(token)).toBeNull();
  });

  it('expired sessions resolve to null', () => {
    const dave = auth.registerUser('dave', 'password123');
    const { token } = auth.createSession(dave.id);
    getDb()
      .prepare('UPDATE sessions SET expires_at = ? WHERE token = ?')
      .run(Date.now() - 1000, token);
    expect(auth.getSessionUser(token)).toBeNull();
  });
});