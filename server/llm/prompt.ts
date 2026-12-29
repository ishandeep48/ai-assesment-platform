import type { AssessmentConfig, Difficulty } from '../../shared/types.js';
import type { QuestionBlueprint } from '../../shared/schemas.js';

/** Topic bank from the assessment spec, grouped by level. */
export const TOPIC_BANK: Record<1 | 2 | 3, string[]> = {
  1: [
    'Arrays',
    'Strings',
    'Loops',
    'Conditions',
    'Functions',
    'Indexing',
    'Variable initialisation',
    'Return statements',
  ],
  2: [
    'Hash maps',
    'Two pointers',
    'Sliding windows',
    'Binary search',
    'Sorting',
    'Recursion',
    'Stack and queue',
    'Linked lists',
  ],
  3: [
    'Trees',
    'Graphs',
    'BFS',
    'DFS',
    '2D arrays',
    'Basic dynamic programming',
    'Memory-related logical mistakes',
    'Complex state management',
  ],
};

export function topicLevel(topic: string): 1 | 2 | 3 {
  for (const level of [1, 2, 3] as const) {
    if ((TOPIC_BANK[level] as string[]).includes(topic)) return level;
  }
  return 2;
}

export const ALL_TOPICS = [...TOPIC_BANK[1], ...TOPIC_BANK[2], ...TOPIC_BANK[3]];

/**
 * Realistic logical-bug taxonomy the generator must draw from — used ONLY for
 * `type: 'debugging'` questions (the buggy starter's bug). Coding questions have
 * no planted bug, so they never touch this.
 */
export const BUG_TAXONOMY = [
  'incorrect loop boundaries',
  'off-by-one errors',
  'incorrect initialisation',
  'wrong comparison operators',
  'incorrect variable updates',
  'integer overflow',
  'wrong data structure usage',
  'incorrect recursion base cases',
  'pointer/reference mistakes',
  'hash map frequency errors',
  'binary search boundary mistakes',
  'sliding-window logic errors',
  'BFS/DFS visited-state errors',
  'incorrect 2D array indexing',
  'basic dynamic programming mistakes',
];

const DIFFICULTY_GUIDE_CODING: Record<Difficulty, string> = {
  Easy: 'A straightforward single-technique problem solvable in ~15-30 lines (one loop / one pass / simple counting or scanning). No recursion, no advanced structures. A beginner who understands the statement should be able to write it.',
  Medium: 'An intermediate technique problem (~30-80 lines): hash maps, two pointers, binary search, sorting with state, or simple recursion. Requires choosing and applying the right algorithm, not just syntax.',
  Hard: 'A non-trivial problem (~60-140 lines): graphs, trees, DP, or complex state management. The correct solution requires reasoning about invariants or transitions, and edge cases matter.',
};

const DIFFICULTY_GUIDE_DEBUGGING: Record<Difficulty, string> = {
  Easy: 'One small, focused logical bug in straightforward code (~20-40 lines). A beginner should spot it after reading the problem and one or two test runs. No recursion, no advanced structures.',
  Medium: 'One or two interacting logical bugs in code using an intermediate technique (~40-90 lines): hash maps, two pointers, binary search, recursion or similar. Requires understanding the algorithm, not just reading syntax.',
  Hard: 'Subtle logical bug(s) in non-trivial code (~80-160 lines): graphs, trees, DP, or complex state. The wrong behaviour may be input-dependent (only some test shapes fail), and the fix requires reasoning about invariants.',
};

// ---------------------------------------------------------------------------
// Stage-2 generation system prompts — one per assessment type.
// ---------------------------------------------------------------------------

export const SYSTEM_PROMPT_CODING = `You are an expert C++ problem setter for an AI-assisted coding assessment platform.
You produce ONE programming challenge as a single JSON object and NOTHING else (no markdown fences, no commentary before or after).

The candidate receives the problem statement and an EMPTY editor, and writes the solution themselves (with an AI assistant's help, under a token budget). There is NO starter code and NO planted bug — the challenge is to produce a correct program from scratch.

The JSON object must have exactly these fields:
{
  "title": string,                          // unique, descriptive
  "problem_statement": string,              // clear, unambiguous; what the program must do
  "input_format": string,                   // exact stdin contract
  "output_format": string,                  // exact stdout contract (nothing else may be printed)
  "constraints": string,                    // value ranges, sizes
  "expected_behaviour": string,             // how a correct program behaves, incl. edge cases
  "intended_approach": string,              // the correct algorithm/approach a solution would use
  "reference_solution": string,             // FULL correct C++17 program, same I/O contract
  "visible_test_cases": [ {"input": string, "expected_output": string} ],
  "hidden_test_cases": [ {"input": string, "expected_output": string, "category": string} ],
  "difficulty": "Easy" | "Medium" | "Hard",
  "topic": string,
  "expected_time_complexity": string,       // e.g. "O(n)"
  "expected_space_complexity": string       // e.g. "O(n)" or "O(1)"
}

HARD RULES (violations make the question unusable):
1. reference_solution MUST compile cleanly with: g++ -std=c++17 -O2, and be a complete program reading stdin and writing stdout.
2. The reference solution MUST pass every visible and hidden test exactly.
3. expected_output must be the EXACT stdout bytes a correct program produces for that input (match the output format precisely; do not add extra text).
4. Programs must be deterministic: no time(), no rand() without a fixed seed, no uninitialized reads.
5. Test inputs must respect the stated constraints and input format exactly.
6. hidden_test_cases must include a spread of categories: "boundary", "empty" (minimum/empty input where permitted), "duplicates", "large", "negative" (negative numbers where applicable), "random". Omit categories that genuinely do not apply to the problem.
7. The problem must be solvable from the statement alone by a competent C++ programmer — do not rely on unstated conventions.
8. Prefer practical tasks over academic puzzles.
9. Do not repeat the problem patterns listed under "do not repeat".
10. TEST SIZE BUDGET (strict — violations truncate or reject the question): every literal "input" must stay under 2000 characters (small, hand-checkable cases only). "large" tests must stay INSIDE the stated constraints (e.g. when the statement says 1 <= k <= n, k must obey it) and must produce NON-EMPTY output on the reference solution — an empty expected output means the fixture is invalid and the question will be rejected. A test case may instead carry a "generator" spec INSTEAD of "input" for large inputs: {"gen":"repeat","line":"<one line>","count":N,"prefix":"..."}, {"gen":"seq","from":A,"to":B,"sep":" "|"\n","prefix":"..."} or {"gen":"random","seed":S,"count":N,"min":A,"max":B,"sep":...,"prefix":"..."}. The harness expands it deterministically before validation, so the "large" hidden test (up to ~100k elements) MUST be generator-backed — never an inlined element list. Your expected_output may be a best guess: the executed reference solution is the oracle and repairs it.`;

export const SYSTEM_PROMPT_DEBUGGING = `You are an expert C++ problem setter for an AI-assisted debugging assessment platform.
You produce ONE debugging challenge as a single JSON object and NOTHING else (no markdown fences, no commentary before or after).

The candidate receives the problem statement and a BUGGY starter program: it compiles and runs, but prints wrong output. The candidate's job is to find and fix the planted logical bug(s) with an AI assistant's help, under a token budget.

The JSON object must have exactly these fields:
{
  "title": string,                          // unique, descriptive
  "problem_statement": string,              // clear, unambiguous; what the program must do
  "input_format": string,                   // exact stdin contract
  "output_format": string,                  // exact stdout contract (nothing else may be printed)
  "constraints": string,                    // value ranges, sizes
  "expected_behaviour": string,             // how a correct program behaves, incl. edge cases
  "buggy_starter_code": string,             // FULL compilable C++17 program with logical bug(s)
  "intended_approach": string,              // the correct algorithm/approach
  "reference_solution": string,             // FULL correct C++17 program, same I/O contract
  "visible_test_cases": [ {"input": string, "expected_output": string} ],
  "hidden_test_cases": [ {"input": string, "expected_output": string, "category": string} ],
  "bug_explanations": [ {"description": string, "fix": string} ],
  // Test cases: EXACTLY one of "input" (small literal, <2000 chars) or
  // "generator" (large tests) — see HARD RULE 13 below.
  "difficulty": "Easy" | "Medium" | "Hard",
  "topic": string,
  "expected_time_complexity": string,       // e.g. "O(n)"
  "expected_space_complexity": string       // e.g. "O(n)" or "O(1)"
}

HARD RULES (violations make the question unusable):
1. buggy_starter_code and reference_solution must BOTH compile cleanly with: g++ -std=c++17 -O2. Each must be a complete program reading stdin and writing stdout.
2. The starter's bug(s) MUST be logical, never syntactic. The starter must compile and must NOT crash, hang, or segfault on the visible tests — it must produce WRONG OUTPUT.
3. Draw bugs from this taxonomy (adapted to the problem): ${BUG_TAXONOMY.join('; ')}.
4. The starter MUST fail at least one visible test case, and pass none of them is fine too — but at least one visible failure is required.
5. The reference solution MUST pass every visible and hidden test exactly.
6. expected_output must be the EXACT stdout bytes a correct program produces for that input (match the output format precisely; do not add extra text).
7. Programs must be deterministic: no time(), no rand() without a fixed seed, no uninitialized reads.
8. Test inputs must respect the stated constraints and input format exactly.
9. hidden_test_cases must include a spread of categories: "boundary", "empty" (minimum/empty input where permitted), "duplicates", "large", "negative" (negative numbers where applicable), "random". Omit categories that genuinely do not apply to the problem.
10. bug_explanations must describe each bug and its fix conceptually (this is revealed to the candidate only AFTER the assessment).
11. The starter code must not contain comments marking the bug or hinting the fix.
12. Do not repeat the problem patterns listed under "do not repeat".
13. TEST SIZE BUDGET (strict — violations truncate or reject the question): every literal "input" must stay under 2000 characters (small, hand-checkable cases only). "large" tests must stay INSIDE the stated constraints (e.g. when the statement says 1 <= k <= n, k must obey it) and must produce NON-EMPTY output on the reference solution — an empty expected output means the fixture is invalid and the question will be rejected. A test case may instead carry a "generator" spec INSTEAD of "input" for large inputs: {"gen":"repeat","line":"<one line>","count":N,"prefix":"..."}, {"gen":"seq","from":A,"to":B,"sep":" "|"\n","prefix":"..."} or {"gen":"random","seed":S,"count":N,"min":A,"max":B,"sep":...,"prefix":"..."}. The harness expands it deterministically before validation, so the "large" hidden test (up to ~100k elements) MUST be generator-backed — never an inlined element list. Your expected_output may be a best guess: the executed reference solution is the oracle and repairs it.`;

export function buildMessages(
  config: AssessmentConfig,
  topic: string,
  recentTitles: string[],
  blueprint?: QuestionBlueprint,
): { role: 'system' | 'user' | 'assistant'; content: string }[] {
  const debugging = config.type === 'debugging';
  const systemPrompt = debugging ? SYSTEM_PROMPT_DEBUGGING : SYSTEM_PROMPT_CODING;
  const guide = (debugging ? DIFFICULTY_GUIDE_DEBUGGING : DIFFICULTY_GUIDE_CODING)[config.difficulty];

  const blueprintBlock = blueprint
    ? `\nREALIZE EXACTLY THIS CONCEPT — it was designed in a dedicated ideation stage; follow it precisely (do not invent a different problem):\n` +
      `- Title: ${blueprint.title}\n` +
      `- Problem idea: ${blueprint.problem_idea}\n` +
      `- Intended (correct) approach: ${blueprint.intended_approach}\n` +
      (debugging && blueprint.bug_nature
        ? `- The logical bug your buggy starter MUST contain: ${blueprint.bug_nature}\n`
        : '')
    : '';

  const user = `Create ONE ${debugging ? 'debugging' : 'programming'} challenge with these parameters:
- difficulty: ${config.difficulty}
- topic: ${topic}
- language: C++17 (stdin/stdout console program)
- visible_test_cases: exactly ${config.visibleCount} test cases (category may be omitted or "normal")
- hidden_test_cases: exactly ${config.hiddenCount} test cases, each with a "category" field (${config.hiddenCount >= 5 ? 'include boundary, and duplicates/large/negative/empty where applicable' : 'include at least boundary and one other category'})
${blueprintBlock}
Difficulty calibration: ${guide}

The program contract: read from stdin exactly as described by input_format, write to stdout exactly as described by output_format.
Test size budget (STRICT): every literal "input" under 2000 characters; the "large" hidden test (up to ~100k elements) MUST be a generator spec — {"gen":"repeat","line":...,"count":N}, {"gen":"seq","from":A,"to":B}, or {"gen":"random","seed":S,"count":N,"min":A,"max":B} with an optional "prefix"/"suffix" for framing lines — the harness expands it deterministically; never inline a 100k-element string (it exceeds the output token ceiling and truncates the question). The generated test must still run in well under 2 seconds with the reference solution.

do not repeat: ${recentTitles.length > 0 ? recentTitles.join(' | ') : '(none — pick any fresh problem within the topic)'}`;

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: user },
  ];
}

// ---------------------------------------------------------------------------
// Stage-1 ideation system prompts — one per assessment type.
// ---------------------------------------------------------------------------

export const SYSTEM_PROMPT_IDEATION_CODING = `You are an expert C++ problem setter for an AI-assisted coding assessment platform.
In THIS stage your only job is to DESIGN the concept of ONE programming challenge — think it through carefully, but produce NO code, NO test cases, and NO programs.

Return a single JSON object and NOTHING else (no markdown fences, no commentary) with exactly these fields:
{
  "title": string,                 // short, descriptive, unique
  "topic": string,                 // the specific topic you were given
  "problem_idea": string,          // 2-4 sentences: what the program reads, computes, and prints
  "intended_approach": string,     // the correct algorithm/approach a solution would use
  "difficulty": "Easy" | "Medium" | "Hard"
}

HARD RULES:
- NO code, NO test cases, NO hidden tests, NO programs in this stage — only the concept, described in prose.
- The idea must be solvable by a human who reads the problem and runs a couple of tests.
- Prefer practical tasks over academic puzzles.
- Pick one concrete, fresh problem within the given topic and difficulty.`;

export const SYSTEM_PROMPT_IDEATION_DEBUGGING = `You are an expert C++ problem setter for an AI-assisted debugging assessment platform.
In THIS stage your only job is to DESIGN the concept of ONE debugging challenge — think it through carefully, but produce NO code, NO test cases, and NO programs.

Return a single JSON object and NOTHING else (no markdown fences, no commentary) with exactly these fields:
{
  "title": string,                 // short, descriptive, unique
  "topic": string,                 // the specific topic you were given
  "problem_idea": string,          // 2-4 sentences: what the program reads, computes, and prints
  "intended_approach": string,     // the correct algorithm/approach a solution would use
  "bug_nature": string,            // the logical bug the buggy starter will contain; describe it precisely, in words, WITHOUT writing code
  "difficulty": "Easy" | "Medium" | "Hard"
}

HARD RULES:
- NO code, NO test cases, NO hidden tests, NO programs in this stage — only the concept, described in prose.
- The bug must be LOGICAL (drawn from the given taxonomy), never syntactic.
- The idea must be solvable by a human who reads the problem and runs a couple of tests.
- Pick one concrete, fresh problem within the given topic and difficulty.`;

export function buildIdeationMessages(
  config: AssessmentConfig,
  topic: string,
  recentTitles: string[],
): { role: 'system' | 'user' | 'assistant'; content: string }[] {
  const debugging = config.type === 'debugging';
  const systemPrompt = debugging ? SYSTEM_PROMPT_IDEATION_DEBUGGING : SYSTEM_PROMPT_IDEATION_CODING;
  const user = `Design the concept for ONE ${debugging ? 'debugging' : 'programming'} challenge:
- difficulty: ${config.difficulty}
- topic: ${topic}
- language: C++17 (stdin/stdout console program)
${
  debugging
    ? `- The buggy starter will contain ONE logical bug drawn from this taxonomy: ${BUG_TAXONOMY.join('; ')}.\n- Describe the bug_nature field as a precise, code-free description of that logical bug.`
    : '- The candidate will write the solution from scratch; describe a problem with a clear, checkable behaviour.'
}

Do not repeat these recent problems: ${recentTitles.length > 0 ? recentTitles.join(' | ') : '(none — pick any fresh problem)'}.

Remember: concept only — no code, no test cases.`;
  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: user },
  ];
}