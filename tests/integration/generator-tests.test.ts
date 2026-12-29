import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dap-gen-tests-'));
process.env.DAP_DATA_DIR = tmpDir;
process.env.DAP_DISABLE_DEDUPE = '1';

const { initDb, closeDb, getDb } = await import('../../server/db.js');
const { seedSettingsFromEnv } = await import('../../server/settings.js');
const sandboxMod = await import('../../server/sandbox/index.js');
const { validateGeneratedQuestion } = await import('../../server/questions.js');
const { getTests } = await import('../../server/assessments.js');
const { stubQuestion } = await import('../../server/llm/stub.js');
const { MAX_INLINE_TEST_CHARS } = await import('../../shared/generators.js');

initDb();
seedSettingsFromEnv(); // LLM_PROVIDER unset -> stub fixtures

const status = await sandboxMod.probeBackends();
const hasSandbox = !!status.active;

/** events/tests carry FKs to assessments — validate() logs events, so real rows. */
function newAssessmentId(): string {
  const id = `gen-${Math.random().toString(36).slice(2)}`;
  getDb()
    .prepare(
      `INSERT INTO assessments (id, status, config_json, type, created_at, status_history_json, attempts_used)
       VALUES (?, 'IN_PROGRESS', '{}', 'coding', ?, '[]', 0)`,
    )
    .run(id, Date.now());
  return id;
}

describe.skipIf(!hasSandbox)('generator-backed large tests (stage-3 validation)', () => {
  afterAll(() => {
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('validates a generator-backed large hidden test and stores the materialised literal', async () => {
    const raw = stubQuestion('Easy', 'coding');
    const result = await validateGeneratedQuestion(newAssessmentId(), raw, 'coding');
    const large = getTests(result.questionId, ['hidden']).find((t) => t.category === 'large');
    expect(large).toBeDefined();
    // The stored test is an ordinary literal — identical bytes to the old inlined
    // fixture — so workbench runs, hidden evaluation and the report stay unchanged.
    expect(large!.input).toBe('10000\n' + '1\n'.repeat(10000));
    expect(large!.input.length).toBeGreaterThan(MAX_INLINE_TEST_CHARS);
    expect(large!.expected_output).toBe('10000');
  });

  it('rejects an oversized inline literal before any sandbox work', async () => {
    const raw = stubQuestion('Easy', 'coding');
    raw.hidden_test_cases[0] = {
      input: 'x'.repeat(MAX_INLINE_TEST_CHARS + 100),
      expected_output: '1',
      category: 'boundary',
    };
    await expect(validateGeneratedQuestion(newAssessmentId(), raw, 'coding')).rejects.toThrow(
      /generator/,
    );
  });

  it('rejects a generator that expands past the materialisation budget', async () => {
    const raw = stubQuestion('Easy', 'coding');
    raw.hidden_test_cases[1] = {
      generator: { gen: 'repeat', line: 'abc', count: 1_000_000 },
      expected_output: '1',
      category: 'large',
    };
    await expect(validateGeneratedQuestion(newAssessmentId(), raw, 'coding')).rejects.toThrow(
      /materialisation budget/,
    );
  });

  it('rejects a large test whose reference output is empty (out-of-bounds fixture)', async () => {
    const raw = stubQuestion('Easy', 'coding');
    // A reference that prints nothing reproduces the k>n bailed-out fixture:
    // the oracle would otherwise "repair" expected to an empty string.
    raw.reference_solution = '#include <iostream>\nint main() {\n    return 0;\n}\n';
    await expect(validateGeneratedQuestion(newAssessmentId(), raw, 'coding')).rejects.toThrow(
      /EMPTY output/,
    );
  });

  it('keeps legacy literal-only tests working (backward compatibility)', async () => {
    // Legacy payloads are small literals — they must pass through untouched.
    // (Oversized legacy literals are exactly what the budget now rejects: test 2.)
    const raw = stubQuestion('Medium', 'coding');
    const idx = raw.hidden_test_cases.findIndex((t) => t.generator != null);
    expect(idx).toBeGreaterThanOrEqual(0);
    raw.hidden_test_cases[idx] = {
      input: 'b' + 'a'.repeat(1497) + '\n', // first unique char is 'b', 1499 chars
      expected_output: 'b',
      category: 'large',
    };
    const result = await validateGeneratedQuestion(newAssessmentId(), raw, 'coding');
    const legacy = getTests(result.questionId, ['hidden']).find((t) => t.category === 'large');
    expect(legacy!.input).toBe('b' + 'a'.repeat(1497) + '\n');
    expect(legacy!.expected_output).toBe('b');
  });
});