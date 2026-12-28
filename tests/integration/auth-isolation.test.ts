import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dap-auth-iso-'));
process.env.DAP_DATA_DIR = tmpDir;

const { initDb, closeDb, getDb } = await import('../../server/db.js');
const auth = await import('../../server/auth.js');
const { createAssessment, listAssessments, getActiveAssessmentId, clearAccountData } =
  await import('../../server/assessments.js');

initDb();

afterAll(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function insertAssessment(
  id: string,
  userId: string | null,
  status: string,
  createdAt = Date.now(),
): void {
  getDb()
    .prepare(
      `INSERT INTO assessments (id, status, config_json, created_at, status_history_json, user_id)
       VALUES (?, ?, '{}', ?, '[]', ?)`,
    )
    .run(id, status, createdAt, userId);
}

function userIdOf(assessmentId: string): string | null {
  const row = getDb()
    .prepare('SELECT user_id FROM assessments WHERE id = ?')
    .get(assessmentId) as { user_id: string | null } | undefined;
  return row?.user_id ?? null;
}

describe('legacy adoption', () => {
  it('the first registered user adopts pre-auth (user_id IS NULL) assessments', () => {
    insertAssessment('legacy-1', null, 'EVALUATED');
    const first = auth.registerUser('owner', 'password123');
    expect(first.role).toBe('admin');
    expect(userIdOf('legacy-1')).toBe(first.id);
  });
});

describe('per-user isolation', () => {
  it('scopes list / active / clear to the owning user', () => {
    const other = auth.registerUser('other', 'password123');
    const third = auth.registerUser('third', 'password123');
    const t0 = Date.now();

    insertAssessment('other-done', other.id, 'EVALUATED', t0 - 20000);
    insertAssessment('third-done', third.id, 'EVALUATED', t0 - 20000);
    expect(listAssessments(other.id).map((a) => a.id)).toEqual(['other-done']);
    expect(listAssessments(third.id).map((a) => a.id)).toEqual(['third-done']);

    insertAssessment('other-active', other.id, 'IN_PROGRESS', t0);
    insertAssessment('third-active', third.id, 'IN_PROGRESS', t0);
    expect(getActiveAssessmentId(other.id)).toBe('other-active');
    expect(getActiveAssessmentId(third.id)).toBe('third-active');

    // Clearing one account never touches another's data.
    expect(clearAccountData(other.id)).toBe(2);
    expect(listAssessments(other.id)).toHaveLength(0);
    expect(listAssessments(third.id).map((a) => a.id).sort()).toEqual([
      'third-active',
      'third-done',
    ]);
  });

  it('createAssessment stamps the authenticated owner', () => {
    const u = auth.registerUser('creator', 'password123');
    const id = createAssessment(
      { difficulty: 'Easy', visibleCount: 2, hiddenCount: 6, durationMin: 20 },
      u.id,
    );
    expect(userIdOf(id)).toBe(u.id);
  });
});