import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dap-retention-'));
process.env.DAP_DATA_DIR = tmpDir;

const { initDb, closeDb, getDb } = await import('../../server/db.js');
const { purgeOldAssessments } = await import('../../server/assessments.js');

const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();

function insertAssessment(
  id: string,
  status: string,
  createdAt: number,
  extra: { evaluated_at?: number; submitted_at?: number } = {},
): void {
  getDb()
    .prepare(
      `INSERT INTO assessments (id, status, config_json, created_at, status_history_json, evaluated_at, submitted_at)
       VALUES (?, ?, '{}', ?, '[]', ?, ?)`,
    )
    .run(id, status, createdAt, extra.evaluated_at ?? null, extra.submitted_at ?? null);
}

function ids(): string[] {
  return getDb()
    .prepare('SELECT id FROM assessments')
    .all()
    .map((r) => (r as { id: string }).id);
}

initDb();

afterAll(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('purgeOldAssessments (retention)', () => {
  it('is a no-op when retentionDays <= 0', () => {
    insertAssessment('a-zero', 'EVALUATED', now - 100 * DAY, { evaluated_at: now - 100 * DAY });
    expect(purgeOldAssessments(0)).toBe(0);
    expect(purgeOldAssessments(-5)).toBe(0);
    expect(ids()).toContain('a-zero'); // nothing deleted
    getDb().prepare('DELETE FROM assessments WHERE id = ?').run('a-zero');
  });

  it('purges old completed assessments but keeps recent and in-progress work', () => {
    // 'new-done' is the most recently created active-status row, so it is the
    // "active" assessment and is additionally protected from purging.
    insertAssessment('old-done', 'EVALUATED', now - 10 * DAY, { evaluated_at: now - 10 * DAY });
    insertAssessment('old-report', 'REPORT_GENERATED', now - 10 * DAY, { submitted_at: now - 10 * DAY });
    insertAssessment('new-done', 'EVALUATED', now, { evaluated_at: now });
    insertAssessment('old-inprog', 'IN_PROGRESS', now - 10 * DAY);

    expect(purgeOldAssessments(5)).toBe(2);

    const left = ids();
    expect(left).toContain('new-done'); // recent kept
    expect(left).toContain('old-inprog'); // in-progress kept
    expect(left).not.toContain('old-done'); // old completed purged
    expect(left).not.toContain('old-report'); // old report purged
  });
});