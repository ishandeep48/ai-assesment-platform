// Node version guard: node:sqlite requires >= 22.13 (flag-free).
const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number);
if (nodeMajor < 22 || (nodeMajor === 22 && nodeMinor < 13)) {
  console.error(
    `This app requires Node.js >= 22.13 (found ${process.versions.node}). ` +
      'If your system node is older, run with the pi-bundled node: ' +
      'PATH="$HOME/.local/share/pi-node/node-v22.23.2-linux-x64/bin:$PATH" npm run dev',
  );
  process.exit(1);
}

// Keep the console clean: node:sqlite is stable enough for our use but still
// emits an ExperimentalWarning on 22.x.
{
  const originalEmit = process.emit.bind(process);
  process.emit = ((name: string | symbol, ...args: unknown[]) => {
    if (
      name === 'warning' &&
      args[0] &&
      typeof args[0] === 'object' &&
      (args[0] as Error & { name?: string }).name === 'ExperimentalWarning' &&
      String((args[0] as Error).message).includes('SQLite')
    ) {
      return false;
    }
    return (originalEmit as (...a: unknown[]) => boolean)(name, ...args);
  }) as typeof process.emit;
}

import express from 'express';
import { rateLimit } from 'express-rate-limit';
import path from 'node:path';
import fs from 'node:fs';
import { initDb, closeDb, queryOne } from './db.js';
import { seedSettingsFromEnv, getLlmSettings, updateLlmSettings, publicLlmSettings, getAppSettings, updateAppSettings } from './settings.js';
import { probeBackends, getSandboxStatus, SandboxUnavailableError } from './sandbox/index.js';
import { createAssessment, startAssessment, saveCode, resetCode, runVisibleTestsAsync, submitAssessment, finishAssessment, requestHint, retryGeneration, cancelGeneration, getAssessmentView, listAssessments, getActiveAssessmentId, getReport, startTimer, clearAccountData, purgeOldAssessments } from './assessments.js';
import { getAnalytics } from './analytics.js';
import { callOpenAI, callAnthropic, listModels, LlmError } from './llm/providers.js';
import { GenerationError } from './llm/index.js';
import { QuestionValidationError } from './questions.js';
import { askAssistant, getAssistantTranscript, recordAssistantCodeInsert, AssistantError } from './assistant.js';
import { parseLlmSettings } from '../shared/schemas.js';
import {
  registerUser,
  authenticate,
  createSession,
  deleteSession,
  getSessionUser,
  pruneExpiredSessions,
  updateDisplayName,
  getUserById,
  AuthError,
  SESSION_COOKIE,
} from './auth.js';
import type { AuthUser } from './auth.js';
import { TOPIC_BANK } from './llm/prompt.js';

initDb();
seedSettingsFromEnv();
pruneExpiredSessions();

const app = express();
app.use(express.json({ limit: '2mb' }));

// --- security headers -------------------------------------------------------
// CSP permits the self-hosted bundle + Monaco's blob: worker (the editor is
// bundled locally, no CDN — see monaco-setup.ts). React inline styles need
// 'unsafe-inline' for style-src; no 'unsafe-eval' is required.
const CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "script-src 'self' blob:",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join('; ');

app.use((_req, res, next) => {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

// --- rate limiting ----------------------------------------------------------
// Generous defaults so normal use and the test suite are unaffected; tighten
// with DAP_RATE_LIMIT_MAX / DAP_RATE_LIMIT_WINDOW_MS when hosting publicly.
const apiLimiter = rateLimit({
  windowMs: parseInt(process.env.DAP_RATE_LIMIT_WINDOW_MS || '', 10) || 5 * 60 * 1000,
  limit: parseInt(process.env.DAP_RATE_LIMIT_MAX || '', 10) || 2000,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests — please slow down.' },
});
app.use('/api', apiLimiter);

// --- auth --------------------------------------------------------------------
type AuthedRequest = express.Request & { user?: AuthUser };

function parseCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) {
      const v = part.slice(idx + 1).trim();
      try {
        return decodeURIComponent(v);
      } catch {
        return v;
      }
    }
  }
  return undefined;
}

function sessionCookieOpts(expires?: Date) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    // Only mark the cookie Secure when actually serving over HTTPS (set
    // DAP_COOKIE_SECURE=1 behind a TLS reverse proxy). Default is plain HTTP/local.
    secure: process.env.DAP_COOKIE_SECURE === '1',
    path: '/',
    ...(expires ? { expires } : {}),
  };
}

function requireAuth(req: express.Request, res: express.Response, next: express.NextFunction): void {
  if (!(req as AuthedRequest).user) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  next();
}

function requireAdmin(req: express.Request, res: express.Response, next: express.NextFunction): void {
  const user = (req as AuthedRequest).user;
  if (!user || user.role !== 'admin') {
    res.status(403).json({ error: 'Admin access required.' });
    return;
  }
  next();
}

// Ownership guard for /api/assessments/<id>…: the assessment must belong to the
// caller. Non-assessment segments (list, create, "active") pass through.
function requireAssessmentOwnership(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction,
): void {
  const user = (req as AuthedRequest).user!;
  const pathOnly = (req.originalUrl || req.url).split('?')[0];
  const seg = pathOnly.match(/^\/api\/assessments\/([^/]+)/)?.[1];
  if (!seg || seg === 'active') {
    next();
    return;
  }
  const row = queryOne<{ user_id: string | null }>('SELECT user_id FROM assessments WHERE id = ?', seg);
  if (!row || row.user_id !== user.userId) {
    res.status(404).json({ error: 'Assessment not found.' });
    return;
  }
  next();
}

// Resolve the session cookie into req.user (non-blocking; routes decide).
app.use('/api', (req, _res, next) => {
  const token = parseCookie(req.headers.cookie, SESSION_COOKIE);
  if (token) {
    const user = getSessionUser(token);
    if (user) (req as AuthedRequest).user = user;
  }
  next();
});

// Everything below /api requires a session except /api/auth, /api/health, /api/topics.
app.use('/api/assessments', requireAuth, requireAssessmentOwnership);
app.use('/api/analytics', requireAuth);
app.use('/api/account', requireAuth);
app.use('/api/settings', requireAuth);
app.use('/api/sandbox', requireAuth);

const wrap = (fn: (req: express.Request, res: express.Response) => unknown | Promise<unknown>) =>
  async (req: express.Request, res: express.Response, next: express.NextFunction) => {
    try {
      await fn(req, res);
    } catch (e) {
      next(e);
    }
  };

// --- health & topics -------------------------------------------------------

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    node: process.versions.node,
    sandbox: getSandboxStatus(),
  });
});

app.get('/api/topics', (_req, res) => {
  res.json(TOPIC_BANK);
});

// --- auth routes (public) ----------------------------------------------------

app.post(
  '/api/auth/register',
  wrap((req, res) => {
    const body = (req.body ?? {}) as { username?: unknown; password?: unknown; displayName?: unknown };
    const user = registerUser(
      typeof body.username === 'string' ? body.username : '',
      typeof body.password === 'string' ? body.password : '',
      typeof body.displayName === 'string' ? body.displayName : undefined,
    );
    const { token, expiresAt } = createSession(user.id);
    res.cookie(SESSION_COOKIE, token, sessionCookieOpts(new Date(expiresAt)));
    res.status(201).json({ user });
  }),
);

app.post(
  '/api/auth/login',
  wrap((req, res) => {
    const body = (req.body ?? {}) as { username?: unknown; password?: unknown };
    const user = authenticate(
      typeof body.username === 'string' ? body.username : '',
      typeof body.password === 'string' ? body.password : '',
    );
    if (!user) {
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }
    const { token, expiresAt } = createSession(user.id);
    res.cookie(SESSION_COOKIE, token, sessionCookieOpts(new Date(expiresAt)));
    res.json({ user });
  }),
);

app.post('/api/auth/logout', (req, res) => {
  const token = parseCookie(req.headers.cookie, SESSION_COOKIE);
  if (token) deleteSession(token);
  res.clearCookie(SESSION_COOKIE, sessionCookieOpts());
  res.json({ ok: true });
});

app.get('/api/auth/me', (req, res) => {
  const user = (req as AuthedRequest).user;
  if (!user) {
    res.status(401).json({ error: 'Not authenticated.' });
    return;
  }
  res.json({ user: getUserById(user.userId) ?? user });
});

app.put(
  '/api/auth/profile',
  requireAuth,
  wrap((req, res) => {
    const user = (req as AuthedRequest).user!;
    const body = (req.body ?? {}) as { displayName?: unknown };
    const updated = updateDisplayName(
      user.userId,
      typeof body.displayName === 'string' ? body.displayName : '',
    );
    res.json({ user: updated });
  }),
);

// --- settings --------------------------------------------------------------

app.get('/api/settings', (req, res) => {
  const userId = (req as AuthedRequest).user!.userId;
  res.json({ llm: publicLlmSettings(getLlmSettings(userId)), app: getAppSettings(userId) });
});

app.put(
  '/api/settings',
  wrap((req, res) => {
    const userId = (req as AuthedRequest).user!.userId;
    const { llm, app: appPatch } = (req.body ?? {}) as { llm?: Record<string, unknown>; app?: Record<string, unknown> };
    if (llm) updateLlmSettings(userId, llm as Parameters<typeof updateLlmSettings>[1]);
    if (appPatch) updateAppSettings(userId, appPatch as Parameters<typeof updateAppSettings>[1]);
    res.json({ llm: publicLlmSettings(getLlmSettings(userId)), app: getAppSettings(userId) });
  }),
);

app.post(
  '/api/settings/test-connection',
  wrap(async (req, res) => {
    const base = getLlmSettings((req as AuthedRequest).user!.userId);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const hasOverrides = Object.keys(body).length > 0;
    const s = hasOverrides ? parseLlmSettings({ ...base, ...body }) : base;
    if (s.provider === 'stub') {
      res.json({ ok: true, detail: 'Stub provider selected — no server call needed. Question generation works offline.' });
      return;
    }
    const testSettings = { ...s, maxTokens: Math.min(s.maxTokens, 64) };
    const call = s.provider === 'anthropic' ? callAnthropic : callOpenAI;
    const t0 = Date.now();
    try {
      const text = await call(testSettings, [{ role: 'user', content: 'Reply with the single word: ok' }]);
      res.json({ ok: true, latencyMs: Date.now() - t0, detail: text.slice(0, 120).trim() || '(empty response)' });
    } catch (e) {
      const err = e as LlmError;
      res.status(502).json({ ok: false, kind: err.kind ?? 'error', error: err.message });
    }
  }),
);

app.post(
  '/api/settings/detect-models',
  wrap(async (req, res) => {
    const base = getLlmSettings((req as AuthedRequest).user!.userId);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const s = Object.keys(body).length > 0 ? parseLlmSettings({ ...base, ...body }) : base;
    if (s.provider === 'stub') {
      res.json({ models: [] });
      return;
    }
    res.json({ models: await listModels(s) });
  }),
);

// --- sandbox -----------------------------------------------------------------

app.get('/api/sandbox/status', (_req, res) => {
  res.json(getSandboxStatus());
});

app.post(
  '/api/sandbox/reprobe',
  requireAdmin,
  wrap(async (_req, res) => {
    res.json(await probeBackends());
  }),
);

// --- assessments ---------------------------------------------------------------

app.post(
  '/api/assessments',
  wrap((req, res) => {
    const id = createAssessment(req.body, (req as AuthedRequest).user!.userId);
    res.status(201).json({ id });
  }),
);

app.delete(
  '/api/account/data',
  wrap((req, res) => {
    const deleted = clearAccountData((req as AuthedRequest).user!.userId);
    res.json({ deleted });
  }),
);

app.get('/api/assessments', (req, res) => {
  res.json(listAssessments((req as AuthedRequest).user!.userId));
});

app.get('/api/assessments/active', (req, res) => {
  res.json({ id: getActiveAssessmentId((req as AuthedRequest).user!.userId) });
});

app.get(
  '/api/assessments/:id',
  wrap((req, res) => {
    res.json(getAssessmentView(req.params.id));
  }),
);

app.post(
  '/api/assessments/:id/start',
  wrap((req, res) => {
    startAssessment(req.params.id);
    res.json(getAssessmentView(req.params.id));
  }),
);

app.put(
  '/api/assessments/:id/code',
  wrap((req, res) => {
    const code = (req.body ?? {}).code;
    if (typeof code !== 'string') {
      res.status(400).json({ error: 'body.code must be a string' });
      return;
    }
    saveCode(req.params.id, code);
    res.json({ ok: true });
  }),
);

app.post(
  '/api/assessments/:id/reset',
  wrap((req, res) => {
    resetCode(req.params.id);
    res.json(getAssessmentView(req.params.id));
  }),
);

app.post(
  '/api/assessments/:id/run-tests',
  wrap(async (req, res) => {
    res.json(await runVisibleTestsAsync(req.params.id));
  }),
);

app.post(
  '/api/assessments/:id/submit',
  wrap(async (req, res) => {
    res.json(await submitAssessment(req.params.id, {}));
  }),
);

app.post(
  '/api/assessments/:id/finish',
  wrap(async (req, res) => {
    await finishAssessment(req.params.id);
    res.json(getAssessmentView(req.params.id));
  }),
);

app.post(
  '/api/assessments/:id/hints',
  wrap((req, res) => {
    res.json(requestHint(req.params.id));
  }),
);

app.post(
  '/api/assessments/:id/assistant',
  wrap(async (req, res) => {
    const body = (req.body ?? {}) as { message?: unknown; code?: unknown };
    const message = body.message;
    const code = body.code;
    if (typeof message !== 'string' || !message.trim() || message.length > 8000) {
      res
        .status(400)
        .json({ error: 'body.message must be a non-empty string (max 8000 characters).' });
      return;
    }
    if (typeof code !== 'string' || code.length > 200_000) {
      res.status(400).json({ error: 'body.code must be a string (max 200000 characters).' });
      return;
    }
    res.json(await askAssistant(req.params.id, message, code));
  }),
);

app.get('/api/assessments/:id/assistant', (req, res) => {
  res.json({ messages: getAssistantTranscript(req.params.id) });
});

// Explicit copy-to-editor attribution: the code itself reaches the editor
// client-side and is persisted through the normal save path (snapshots +
// code_modified events); this endpoint only records WHERE it came from.
app.post(
  '/api/assessments/:id/assistant/insert',
  wrap((req, res) => {
    const body = (req.body ?? {}) as { assistantMessageId?: unknown };
    const messageId = body.assistantMessageId;
    if (typeof messageId !== 'number' || !Number.isInteger(messageId) || messageId <= 0) {
      res.status(400).json({ error: 'body.assistantMessageId must be a positive integer.' });
      return;
    }
    recordAssistantCodeInsert(req.params.id, messageId);
    res.json({ ok: true });
  }),
);

app.post(
  '/api/assessments/:id/retry-generation',
  wrap(async (req, res) => {
    res.json({ started: true });
    await retryGeneration(req.params.id);
  }),
);

app.post('/api/assessments/:id/cancel', (req, res) => {
  try {
    cancelGeneration(req.params.id);
    res.json({ ok: true });
  } catch (e) {
    res.status(409).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

// --- analytics -----------------------------------------------------------------

app.get('/api/analytics', (req, res) => {
  res.json(getAnalytics((req as AuthedRequest).user!.userId));
});

app.get(
  '/api/assessments/:id/report',
  wrap((req, res) => {
    const report = getReport(req.params.id);
    if (!report) {
      res.status(404).json({ error: 'Report not available for this assessment yet.' });
      return;
    }
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${report.filename}"`);
    res.send(report.markdown);
  }),
);

// --- static frontend -----------------------------------------------------------

// Unknown API paths are API errors, not SPA navigations: JSON 404 instead of
// the index.html the SPA fallback would serve.
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

const distDir = path.join(process.cwd(), 'web', 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
} else {
  // No client bundle: standalone HTML error pages instead of express defaults.
  app.use((req, res) => {
    if (req.path.startsWith('/api')) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.status(404).type('html').send(htmlErrorPage(404, 'Page not found'));
  });
}

/** Minimal standalone HTML error page (system-wide 404/500 when the SPA can't answer). */
function htmlErrorPage(status: number, message: string): string {
  const safe = message.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c] as string);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${status} — ${safe}</title>
<style>
  body { margin:0; min-height:100dvh; display:flex; align-items:center; justify-content:center;
         background:#14181f; color:#e7eaf0; font:14px/1.5 system-ui, sans-serif; }
  .card { max-width:520px; margin:16px; padding:32px 24px; text-align:center;
          background:#1a1f29; border:1px solid #2e3542; border-radius:10px; }
  .code { font-size:44px; font-weight:700; color:#d49b4b; }
  h1 { font-size:19px; margin:8px 0; }
  p { color:#a2abba; margin:0 0 16px; }
  a { color:#d49b4b; }
</style></head>
<body><div class="card">
  <div class="code">${status}</div>
  <h1>${safe}</h1>
  <p>The AI-Assisted Assessment Platform hit an error while handling this request.</p>
  <a href="/app">Go to dashboard</a>
</div></body></html>`;
}

// --- error handling ---------------------------------------------------------------

app.use(
  (
    err: Error,
    req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    // Browser navigations get the system-wide HTML 500 page; API callers get JSON.
    const wantsHtml =
      !req.path.startsWith('/api') && (req.headers.accept ?? '').includes('text/html');
    if (wantsHtml) {
      res.status(500).type('html').send(htmlErrorPage(500, err.message || 'Internal server error'));
      return;
    }
    if (err instanceof SandboxUnavailableError) {
      res.status(503).json({ error: err.message, instructions: err.instructions });
      return;
    }
    if (err instanceof GenerationError) {
      res.status(502).json({ error: err.message, details: err.details });
      return;
    }
    if (err instanceof LlmError) {
      res.status(502).json({ error: err.message, kind: err.kind });
      return;
    }
    if (err instanceof QuestionValidationError) {
      res.status(422).json({ error: err.message });
      return;
    }
    if (err instanceof AssistantError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err instanceof AuthError) {
      res.status(400).json({ error: err.message });
      return;
    }
    if (err.name === 'ZodError') {
      // details MUST be an array: the client renders it as a list (a string
      // here used to crash the error banner and blank the page).
      const issues = (err as { issues?: { path?: (string | number)[]; message?: string }[] }).issues;
      res.status(400).json({
        error: 'Invalid request',
        details: Array.isArray(issues)
          ? issues.slice(0, 8).map((i) => `${(i.path ?? []).join('.') || '(root)'}: ${i.message ?? ''}`)
          : [String(err)],
      });
      return;
    }
    console.error('[api error]', err);
    res.status(500).json({ error: err.message || 'Internal server error' });
  },
);

const PORT = parseInt(process.env.PORT || '5177', 10);
const timer = startTimer();

// Retention (opt-in via DAP_RETENTION_DAYS): purge assessments completed
// longer than N days ago. Off by default so no data is ever deleted by surprise.
const retentionDays = parseInt(process.env.DAP_RETENTION_DAYS || '0', 10);
let retentionTimer: NodeJS.Timeout | undefined;
if (retentionDays > 0) {
  const purged = purgeOldAssessments(retentionDays);
  if (purged > 0) console.log(`Retention: purged ${purged} assessment(s) older than ${retentionDays} day(s).`);
  retentionTimer = setInterval(() => {
    try {
      purgeOldAssessments(retentionDays);
    } catch {
      /* non-fatal; retried on the next daily sweep */
    }
  }, 24 * 60 * 60 * 1000);
}

const server = app.listen(PORT, () => {
  console.log(`AI-Assisted Assessment Platform API listening on http://localhost:${PORT}`);
  void probeBackends().then((s) => {
    if (s.active) {
      console.log(`Sandbox backend: ${s.active} (tier: ${s.tier})`);
    } else {
      console.warn(`Sandbox unavailable: ${s.lastError}`);
    }
  });
});

function shutdown() {
  clearInterval(timer);
  if (retentionTimer) clearInterval(retentionTimer);
  // Force-close keep-alive connections first; a plain server.close() can hang
  // forever on them (and the fallback timer must be ref'd to guarantee exit).
  server.closeAllConnections?.();
  server.close(() => {
    closeDb();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 2000);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);