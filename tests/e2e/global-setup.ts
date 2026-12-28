import fs from 'node:fs';
import path from 'node:path';
import { request } from '@playwright/test';

const BASE = 'http://localhost:5178';
const AUTH_FILE = path.join(process.cwd(), 'tests', 'e2e', '.auth', 'user.json');

/**
 * Screenshots dir for the rendered-verification audit. DB cleanup for the e2e
 * server happens in the webServer command (playwright.config.ts) — it must run
 * BEFORE the server process starts, which globalSetup cannot guarantee.
 *
 * The e2e database is fresh on every run, so the first registration here becomes
 * the admin. Its session cookie is saved as a Playwright storageState that every
 * test context inherits — the whole suite runs signed in, with no auth bypass in
 * the application code.
 */
export default async function globalSetup() {
  fs.mkdirSync(path.join(process.cwd(), 'tests', 'e2e', 'screenshots'), { recursive: true });
  fs.mkdirSync(path.join(process.cwd(), 'tests', 'e2e', '.auth'), { recursive: true });

  const ctx = await request.newContext({ baseURL: BASE });
  const creds = { username: 'e2e-admin', password: 'e2e-password-123', displayName: 'E2E Admin' };
  let res = await ctx.post('/api/auth/register', { data: creds });
  if (!res.ok()) {
    // A fresh DB makes the first register succeed; fall back to login just in case.
    res = await ctx.post('/api/auth/login', {
      data: { username: creds.username, password: creds.password },
    });
  }
  if (!res.ok()) {
    await ctx.dispose();
    throw new Error(`e2e auth setup failed — register and login both rejected (${res.status()})`);
  }
  await ctx.storageState({ path: AUTH_FILE });
  await ctx.dispose();
}