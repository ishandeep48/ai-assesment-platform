import { randomUUID } from 'node:crypto';
import { getDb, queryAll, queryOne } from './db.js';
import type { EventType } from '../shared/types.js';

export type { EventType };

export function logEvent(
  assessmentId: string,
  type: EventType,
  payload: Record<string, unknown> = {},
): void {
  getDb()
    .prepare('INSERT INTO events (assessment_id, ts, type, payload_json) VALUES (?, ?, ?, ?)')
    .run(assessmentId, Date.now(), type, JSON.stringify(payload));
}

export interface EventRow {
  id: number;
  ts: number;
  type: string;
  payload_json: string;
}

export function getEvents(assessmentId: string): EventRow[] {
  return queryAll<EventRow>(
    'SELECT id, ts, type, payload_json FROM events WHERE assessment_id = ? ORDER BY ts, id',
    assessmentId,
  );
}

export type SnapshotTrigger = 'start' | 'autosave' | 'test_run' | 'reset' | 'submit';

export function captureSnapshot(
  assessmentId: string,
  trigger: SnapshotTrigger,
  code: string,
): void {
  getDb()
    .prepare(
      'INSERT INTO code_snapshots (assessment_id, ts, trigger, code) VALUES (?, ?, ?, ?)',
    )
    .run(assessmentId, Date.now(), trigger, code);
}

export function getLastSnapshot(assessmentId: string): { ts: number; code: string } | null {
  const row = queryOne<{ ts: number; code: string }>(
    'SELECT ts, code FROM code_snapshots WHERE assessment_id = ? ORDER BY ts DESC, id DESC LIMIT 1',
    assessmentId,
  );
  return row ?? null;
}

export function getSnapshots(assessmentId: string): { id: number; ts: number; trigger: string; code: string }[] {
  return queryAll<{ id: number; ts: number; trigger: string; code: string }>(
    'SELECT id, ts, trigger, code FROM code_snapshots WHERE assessment_id = ? ORDER BY ts, id',
    assessmentId,
  );
}

export function newId(): string {
  return randomUUID();
}