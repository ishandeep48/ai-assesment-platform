import { getDb, queryOne } from './db.js';
import type { AssessmentStatus } from '../shared/types.js';

/**
 * Server-authoritative assessment state machine.
 * Happy path: IDLE -> GENERATING_QUESTION -> READY -> IN_PROGRESS -> SUBMITTED
 *   -> RUNNING_HIDDEN_TESTS -> EVALUATED -> REPORT_GENERATED
 * EVALUATED -> IN_PROGRESS is allowed only while submission attempts remain
 * and the deadline has not passed (resubmit-and-revise path).
 * GENERATING_QUESTION -> CANCELLED is the user aborting generation; a
 * cancelled assessment can only be retried back into GENERATING_QUESTION.
 */
const TRANSITIONS: Record<AssessmentStatus, AssessmentStatus[]> = {
  IDLE: ['GENERATING_QUESTION'],
  GENERATING_QUESTION: ['READY', 'IDLE', 'CANCELLED'],
  CANCELLED: ['GENERATING_QUESTION'],
  READY: ['IN_PROGRESS'],
  IN_PROGRESS: ['SUBMITTED'],
  SUBMITTED: ['RUNNING_HIDDEN_TESTS'],
  RUNNING_HIDDEN_TESTS: ['EVALUATED'],
  EVALUATED: ['REPORT_GENERATED', 'IN_PROGRESS'],
  REPORT_GENERATED: [],
};

export function canTransition(from: AssessmentStatus, to: AssessmentStatus): boolean {
  return TRANSITIONS[from]?.includes(to) ?? false;
}

export function setStatus(assessmentId: string, to: AssessmentStatus): void {
  const db = getDb();
  const row = queryOne<{ status: AssessmentStatus; status_history_json: string }>(
    'SELECT status, status_history_json FROM assessments WHERE id = ?',
    assessmentId,
  );
  if (!row) throw new Error(`Assessment ${assessmentId} not found`);
  if (!canTransition(row.status, to)) {
    throw new Error(`Illegal transition ${row.status} -> ${to}`);
  }
  const history = JSON.parse(row.status_history_json) as { status: string; ts: number }[];
  history.push({ status: to, ts: Date.now() });
  db.prepare('UPDATE assessments SET status = ?, status_history_json = ? WHERE id = ?').run(
    to,
    JSON.stringify(history),
    assessmentId,
  );
}

export function getStatus(assessmentId: string): AssessmentStatus {
  const row = queryOne<{ status: AssessmentStatus }>(
    'SELECT status FROM assessments WHERE id = ?',
    assessmentId,
  );
  if (!row) throw new Error(`Assessment ${assessmentId} not found`);
  return row.status;
}