/**
 * Deterministic test-input generators for LARGE hidden tests.
 *
 * A 100k-element literal input serialises to ~30-60k output tokens: it blows
 * the Stage-2 output ceiling, truncates the whole question JSON, and triggers
 * multi-minute truncation retries. Instead the generator model emits a compact
 * spec (e.g. {"gen":"repeat","line":"1\n","count":100000}) and THIS harness
 * expands it deterministically before sandbox validation — the LLM never pays
 * for the payload, and the stored test is an ordinary literal string so every
 * downstream reader (validator, workbench runs, hidden-test evaluation, report)
 * stays unchanged.
 *
 * Expansion is pure and seeded (mulberry32 for `random`): same spec in, same
 * bytes out, on every machine — required because the reference solution's
 * executed output is the oracle for expected outputs.
 */

/** Inline literal test inputs stay small: hand-checkable edge cases only. */
export const MAX_INLINE_TEST_CHARS = 2_000;
/** Hard cap on generated element counts (any primitive). */
export const MAX_GENERATOR_COUNT = 1_000_000;
/** Hard cap on the expanded stdin a single test may materialise to (2 MB). */
export const MAX_MATERIALIZED_TEST_CHARS = 2_000_000;

/**
 * Why a test case's payload is rejected, or null when it is within budget.
 * Generator-backed cases are size-checked at expansion time (see
 * expandTestGenerator); literal cases are checked here, BEFORE any sandbox or
 * LLM retry can waste minutes on them.
 */
export function inlineTestBudgetIssue(input: string | undefined): string | null {
  if (input == null) return null; // generator-backed: checked at expansion
  if (input.length > MAX_INLINE_TEST_CHARS) {
    return (
      `inline test input is ${input.length} characters — over the ${MAX_INLINE_TEST_CHARS}-char ` +
      'size budget. Keep literal inputs small and hand-checkable; express large inputs (tens of ' +
      'thousands of elements) as a "generator" spec instead: {"gen":"repeat","line":...,"count":N} ' +
      '{"gen":"seq","from":A,"to":B} or {"gen":"random","seed":S,"count":N,"min":A,"max":B}.'
    );
  }
  return null;
}

/** One primitive of the generator DSL; mirrors testGeneratorSchema in schemas.ts. */
export type TestGenerator =
  | {
      gen: 'repeat';
      line: string;
      count: number;
      prefix?: string;
      suffix?: string;
    }
  | {
      gen: 'seq';
      from: number;
      to: number;
      sep?: ' ' | '\n';
      prefix?: string;
      suffix?: string;
    }
  | {
      gen: 'random';
      seed: number;
      count: number;
      min: number;
      max: number;
      sep?: ' ' | '\n';
      prefix?: string;
      suffix?: string;
    };

/** mulberry32 — small, fast, deterministic across runs and machines. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Pure: expand a generator spec into the literal stdin bytes it stands for.
 * Throws when the expansion would exceed MAX_MATERIALIZED_TEST_CHARS (the
 * caller turns that into a validation error).
 */
export function expandTestGenerator(spec: TestGenerator): string {
  const prefix = spec.prefix ?? '';
  const suffix = spec.suffix ?? '';
  let body: string;
  switch (spec.gen) {
    case 'repeat': {
      if (spec.count < 1 || spec.count > MAX_GENERATOR_COUNT) {
        throw new Error(`generator count ${spec.count} out of range (1..${MAX_GENERATOR_COUNT})`);
      }
      body = spec.line.repeat(spec.count);
      break;
    }
    case 'seq': {
      const span = spec.to - spec.from + 1;
      if (span < 1 || span > MAX_GENERATOR_COUNT) {
        throw new Error(`generator span ${span} out of range (1..${MAX_GENERATOR_COUNT})`);
      }
      const sep = spec.sep ?? ' ';
      const parts: string[] = new Array(span);
      for (let i = 0; i < span; i++) parts[i] = String(spec.from + i);
      body = parts.join(sep);
      break;
    }
    case 'random': {
      if (spec.count < 1 || spec.count > MAX_GENERATOR_COUNT) {
        throw new Error(`generator count ${spec.count} out of range (1..${MAX_GENERATOR_COUNT})`);
      }
      if (spec.max < spec.min) throw new Error('generator random max < min');
      const rnd = mulberry32(spec.seed);
      const range = spec.max - spec.min + 1;
      const parts: string[] = new Array(spec.count);
      for (let i = 0; i < spec.count; i++) {
        parts[i] = String(spec.min + Math.floor(rnd() * range));
      }
      body = parts.join(spec.sep ?? ' ');
      break;
    }
  }
  const out = prefix + body + suffix;
  if (out.length > MAX_MATERIALIZED_TEST_CHARS) {
    throw new Error(
      `generator expands to ${out.length} characters — over the ${MAX_MATERIALIZED_TEST_CHARS}-char materialisation budget`,
    );
  }
  return out;
}

/**
 * Pure: a raw LLM test case (literal OR generator) → literal stdin + expected
 * output. Legacy literal cases pass through untouched (backward compatible);
 * generator-backed cases are expanded here, once, at validation time.
 */
export function materializeRawTestCase(t: {
  input?: string;
  generator?: TestGenerator;
  expected_output: string;
}): { input: string; expected_output: string } {
  if (t.generator) {
    return { input: expandTestGenerator(t.generator), expected_output: t.expected_output };
  }
  return { input: t.input ?? '', expected_output: t.expected_output };
}