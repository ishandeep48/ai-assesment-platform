import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite';

// Loaded via require() so bundlers/test-transformers (vite/vitest) do not try
// to resolve the node:sqlite builtin. Node >= 22.13 required (see index.ts guard).
const nodeRequire = createRequire(import.meta.url);
const { DatabaseSync } = nodeRequire('node:sqlite') as typeof import('node:sqlite');

export const DATA_DIR = process.env.DAP_DATA_DIR || path.join(process.cwd(), 'data');
export const DB_PATH = path.join(DATA_DIR, 'app.db');
export const RUNS_DIR = path.join(DATA_DIR, 'runs');

let db: DatabaseSyncType | null = null;

export type SqlParam = string | number | bigint | null | Uint8Array;

export function getDb(): DatabaseSyncType {
  if (!db) throw new Error('Database not initialized');
  return db;
}

/** Typed query helpers: node:sqlite returns Record<string, SQLOutputValue> rows. */
export function queryAll<T>(sql: string, ...params: SqlParam[]): T[] {
  return getDb().prepare(sql).all(...params) as unknown as T[];
}

export function queryOne<T>(sql: string, ...params: SqlParam[]): T | undefined {
  return getDb().prepare(sql).get(...params) as unknown as T | undefined;
}

const SCHEMA_V1 = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS assessments (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  config_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  deadline_at INTEGER,
  submitted_at INTEGER,
  evaluated_at INTEGER,
  time_used_s REAL,
  working_code TEXT,
  final_code TEXT,
  status_history_json TEXT NOT NULL DEFAULT '[]',
  attempts_used INTEGER NOT NULL DEFAULT 0,
  score REAL,
  score_json TEXT,
  report_text TEXT,
  reveal_hidden_snapshot INTEGER,
  last_error TEXT,
  question_id TEXT
);
CREATE TABLE IF NOT EXISTS questions (
  id TEXT PRIMARY KEY,
  assessment_id TEXT NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  statement TEXT NOT NULL,
  input_format TEXT NOT NULL,
  output_format TEXT NOT NULL,
  constraints TEXT NOT NULL,
  expected_behaviour TEXT NOT NULL,
  intended_approach TEXT NOT NULL,
  starter_code TEXT NOT NULL,
  reference_code TEXT NOT NULL,
  bug_explanations_json TEXT NOT NULL,
  difficulty TEXT NOT NULL,
  topic TEXT NOT NULL,
  time_complexity TEXT NOT NULL,
  space_complexity TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  generation_meta_json TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS tests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('visible','hidden')),
  category TEXT NOT NULL,
  input TEXT NOT NULL,
  expected_output TEXT NOT NULL,
  ord INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  assessment_id TEXT NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  ts INTEGER NOT NULL,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS code_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  assessment_id TEXT NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  ts INTEGER NOT NULL,
  trigger TEXT NOT NULL,
  code TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS test_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  assessment_id TEXT NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  ts INTEGER NOT NULL,
  kind TEXT NOT NULL,
  compile_ok INTEGER NOT NULL,
  compile_output TEXT NOT NULL DEFAULT '',
  results_json TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  backend TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_tests_question ON tests(question_id, kind);
CREATE INDEX IF NOT EXISTS idx_events_assessment ON events(assessment_id, ts);
CREATE INDEX IF NOT EXISTS idx_snapshots_assessment ON code_snapshots(assessment_id, ts);
CREATE INDEX IF NOT EXISTS idx_runs_assessment ON test_runs(assessment_id, ts);
CREATE INDEX IF NOT EXISTS idx_questions_assessment ON questions(assessment_id);
`;

const SCHEMA_V2 = `
CREATE TABLE IF NOT EXISTS assistant_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  assessment_id TEXT NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  ts INTEGER NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content TEXT NOT NULL,
  blocked INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_assistant_assessment ON assistant_messages(assessment_id, ts);
`;

// V3: live three-stage generation progress on the assessment row (additive).
const SCHEMA_V3 = `
ALTER TABLE assessments ADD COLUMN generation_progress_json TEXT NOT NULL DEFAULT '{}';
`;

// V4: AI-assessment budget + per-message assistant usage logging (additive —
// old rows get the defaults, so pre-V4 databases remain readable as-is).
const SCHEMA_V4 = `
ALTER TABLE assessments ADD COLUMN ai_tokens_used INTEGER NOT NULL DEFAULT 0;
ALTER TABLE assessments ADD COLUMN ai_requests_used INTEGER NOT NULL DEFAULT 0;
ALTER TABLE assessments ADD COLUMN ai_budget_exhausted TEXT;
ALTER TABLE assistant_messages ADD COLUMN input_tokens INTEGER;
ALTER TABLE assistant_messages ADD COLUMN output_tokens INTEGER;
ALTER TABLE assistant_messages ADD COLUMN tokens_estimated INTEGER NOT NULL DEFAULT 0;
ALTER TABLE assistant_messages ADD COLUMN model TEXT NOT NULL DEFAULT '';
ALTER TABLE assistant_messages ADD COLUMN duration_ms INTEGER;
ALTER TABLE assistant_messages ADD COLUMN code_generated INTEGER NOT NULL DEFAULT 0;
ALTER TABLE assistant_messages ADD COLUMN copied_to_editor INTEGER NOT NULL DEFAULT 0;
`;

// V5: assessment kind (additive). 'debugging' = fix a planted-bug starter,
// 'coding' = write from scratch. Existing rows are backfilled from the stored
// question: a non-empty starter_code means the assessment was a debugging one.
// New rows always write the column explicitly from the config.
const SCHEMA_V5 = `
ALTER TABLE assessments ADD COLUMN type TEXT NOT NULL DEFAULT 'coding';
UPDATE assessments SET type = 'debugging'
  WHERE question_id IS NOT NULL
    AND question_id IN (SELECT id FROM questions WHERE starter_code <> '');
`;

// V6: authentication + per-user data isolation (additive). users + sessions
// tables; assessments gains a nullable user_id. Legacy rows (user_id IS NULL)
// are adopted by the first account created (see auth.ts registerUser).
const SCHEMA_V6 = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'user',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
ALTER TABLE assessments ADD COLUMN user_id TEXT;
CREATE INDEX IF NOT EXISTS idx_assessments_user ON assessments(user_id);
`;

// V7: per-user settings (additive). The global `settings` table stays as the
// instance default; `user_settings` holds per-user overrides keyed by
// (user_id, key). A user's effective setting = global merged with their own.
const SCHEMA_V7 = `
CREATE TABLE IF NOT EXISTS user_settings (
  user_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);
`;

/**
 * Forward-only migration. Backs the DB file up before applying so a failed
 * migration can always be restored from data/app.db.bak-<ts>.
 */
export function initDb(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(RUNS_DIR, { recursive: true });

  const existed = fs.existsSync(DB_PATH);
  db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
  const rows = queryAll<{ version: number }>('SELECT version FROM schema_version');
  const version = rows.length ? rows[0].version : 0;

  if (version < 1) {
    if (existed && fs.statSync(DB_PATH).size > 0) {
      const bak = `${DB_PATH}.bak-${Date.now()}`;
      fs.copyFileSync(DB_PATH, bak);
    }
    db.exec(SCHEMA_V1);
    if (rows.length === 0) {
      db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(1);
    } else {
      db.prepare('UPDATE schema_version SET version = 1').run();
    }
  }

  if (version < 2) {
    if (existed && fs.statSync(DB_PATH).size > 0) {
      const bak = `${DB_PATH}.bak-${Date.now()}`;
      fs.copyFileSync(DB_PATH, bak);
    }
    db.exec(SCHEMA_V2);
    db.prepare('UPDATE schema_version SET version = 2').run();
  }

  if (version < 3) {
    if (existed && fs.statSync(DB_PATH).size > 0) {
      const bak = `${DB_PATH}.bak-${Date.now()}`;
      fs.copyFileSync(DB_PATH, bak);
    }
    db.exec(SCHEMA_V3);
    db.prepare('UPDATE schema_version SET version = 3').run();
  }

  if (version < 4) {
    if (existed && fs.statSync(DB_PATH).size > 0) {
      const bak = `${DB_PATH}.bak-${Date.now()}`;
      fs.copyFileSync(DB_PATH, bak);
    }
    db.exec(SCHEMA_V4);
    db.prepare('UPDATE schema_version SET version = 4').run();
  }

  if (version < 5) {
    if (existed && fs.statSync(DB_PATH).size > 0) {
      const bak = `${DB_PATH}.bak-${Date.now()}`;
      fs.copyFileSync(DB_PATH, bak);
    }
    db.exec(SCHEMA_V5);
    db.prepare('UPDATE schema_version SET version = 5').run();
  }

  if (version < 6) {
    if (existed && fs.statSync(DB_PATH).size > 0) {
      const bak = `${DB_PATH}.bak-${Date.now()}`;
      fs.copyFileSync(DB_PATH, bak);
    }
    db.exec(SCHEMA_V6);
    db.prepare('UPDATE schema_version SET version = 6').run();
  }

  if (version < 7) {
    if (existed && fs.statSync(DB_PATH).size > 0) {
      const bak = `${DB_PATH}.bak-${Date.now()}`;
      fs.copyFileSync(DB_PATH, bak);
    }
    db.exec(SCHEMA_V7);
    db.prepare('UPDATE schema_version SET version = 7').run();
  }

  // Boot-time sweep: remove stale run directories from interrupted sessions.
  try {
    for (const name of fs.readdirSync(RUNS_DIR)) {
      fs.rmSync(path.join(RUNS_DIR, name), { recursive: true, force: true });
    }
  } catch {
    /* non-fatal */
  }
}

export function closeDb(): void {
  db?.close();
  db = null;
}