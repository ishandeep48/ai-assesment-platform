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

const DIFFICULTY_GUIDE: Record<Difficulty, string> = {
  Easy: 'A straightforward single-technique problem solvable in ~15-30 lines (one loop / one pass / simple counting or scanning). No recursion, no advanced structures. A beginner who understands the statement should be able to write it.',
  Medium: 'An intermediate technique problem (~30-80 lines): hash maps, two pointers, binary search, sorting with state, or simple recursion. Requires choosing and applying the right algorithm, not just syntax.',
  Hard: 'A non-trivial problem (~60-140 lines): graphs, trees, DP, or complex state management. The correct solution requires reasoning about invariants or transitions, and edge cases matter.',
};

export const SYSTEM_PROMPT = `You are an expert C++ problem setter for an AI-assisted coding assessment platform.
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
9. Do not repeat the problem patterns listed under "do not repeat".`;

export function buildMessages(
  config: AssessmentConfig,
  topic: string,
  recentTitles: string[],
  blueprint?: QuestionBlueprint,
): { role: 'system' | 'user' | 'assistant'; content: string }[] {
  const blueprintBlock = blueprint
    ? `\nREALIZE EXACTLY THIS CONCEPT — it was designed in a dedicated ideation stage; follow it precisely (do not invent a different problem):\n` +
      `- Title: ${blueprint.title}\n` +
      `- Problem idea: ${blueprint.problem_idea}\n` +
      `- Intended (correct) approach: ${blueprint.intended_approach}\n`
    : '';
  const user = `Create ONE programming challenge with these parameters:
- difficulty: ${config.difficulty}
- topic: ${topic}
- language: C++17 (stdin/stdout console program)
- visible_test_cases: exactly ${config.visibleCount} test cases (category may be omitted or "normal")
- hidden_test_cases: exactly ${config.hiddenCount} test cases, each with a "category" field (${config.hiddenCount >= 5 ? 'include boundary, and duplicates/large/negative/empty where applicable' : 'include at least boundary and one other category'})
${blueprintBlock}
Difficulty calibration: ${DIFFICULTY_GUIDE[config.difficulty]}

The program contract: read from stdin exactly as described by input_format, write to stdout exactly as described by output_format. Keep constraints modest so tests are small and fast (the "large" hidden test may be up to ~100k elements but must still run in well under 2 seconds with the reference solution).

do not repeat: ${recentTitles.length > 0 ? recentTitles.join(' | ') : '(none — pick any fresh problem within the topic)'}`;

  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: user },
  ];
}

/** Stage-1 system prompt: design the question's CONCEPT only — never code or tests. */
export const SYSTEM_PROMPT_IDEATION = `You are an expert C++ problem setter for an AI-assisted coding assessment platform.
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

export function buildIdeationMessages(
  config: AssessmentConfig,
  topic: string,
  recentTitles: string[],
): { role: 'system' | 'user' | 'assistant'; content: string }[] {
  const user = `Design the concept for ONE programming challenge:
- difficulty: ${config.difficulty}
- topic: ${topic}
- language: C++17 (stdin/stdout console program)
- The candidate will write the solution from scratch; describe a problem with a clear, checkable behaviour.

Do not repeat these recent problems: ${recentTitles.length > 0 ? recentTitles.join(' | ') : '(none — pick any fresh problem)'}.

Remember: concept only — no code, no test cases.`;
  return [
    { role: 'system', content: SYSTEM_PROMPT_IDEATION },
    { role: 'user', content: user },
  ];
}