import type { GeneratedQuestionRaw } from '../../shared/schemas.js';
import type { AssessmentType, Difficulty } from '../../shared/types.js';

/**
 * Deterministic offline question fixtures used when provider = "stub" and by
 * the automated test-suite. Every fixture was verified by hand:
 *  - the reference solution compiles with g++ -std=c++17 -O2 and passes every
 *    visible and hidden test (it is the oracle)
 *  - for DEBUGGING type: the buggy starter compiles and produces wrong output
 *    on at least one visible test without crashing or hanging
 *
 * Both types share the same base problem (statement/tests/reference); the
 * debugging variant adds the buggy starter + the (post-assessment) bug
 * explanations, and its statement tells the candidate a starter is buggy. The
 * coding variant is clean: empty editor, write from scratch.
 */

/** Fields identical for both assessment types, per difficulty. */
const BASE: Record<
  Difficulty,
  Omit<GeneratedQuestionRaw, 'problem_statement' | 'buggy_starter_code' | 'bug_explanations'>
> = {
  Easy: {
    title: 'Counting the Positive Numbers',
    input_format:
      'The first line contains a single integer n (0 <= n <= 100000). The second line contains n ' +
      'integers separated by spaces. If n = 0, the second line may be empty.',
    output_format: 'A single line containing one integer: the number of strictly positive values.',
    constraints: '0 <= n <= 100000; each value fits in a signed 32-bit integer.',
    expected_behaviour:
      'Read n, then n integers. Output how many are > 0. Zeros and negatives must not be counted.',
    intended_approach:
      'Read all n values and increment a counter only when the value is strictly greater than zero.',
    reference_solution: `#include <iostream>
using namespace std;

int main() {
    int n;
    if (!(cin >> n)) return 0;
    int count = 0;
    for (int i = 0; i < n; i++) {
        int x;
        cin >> x;
        if (x > 0) {
            count++;
        }
    }
    cout << count << endl;
    return 0;
}
`,
    visible_test_cases: [
      { input: '5\n1 -2 3 0 4\n', expected_output: '3', category: 'normal' },
      { input: '3\n-1 -2 -3\n', expected_output: '0', category: 'normal' },
    ],
    hidden_test_cases: [
      { input: '1\n0\n', expected_output: '0', category: 'boundary' },
      { input: '0\n', expected_output: '0', category: 'empty' },
      { input: '6\n2 2 2 2 2 2\n', expected_output: '6', category: 'duplicates' },
      { input: '4\n-5 -1 0 0\n', expected_output: '0', category: 'negative' },
      // Generator-backed "large" test: the harness expands it to the same
      // 10001-line literal the old fixture inlined — no 10k-element JSON cost.
      {
        generator: { gen: 'repeat', line: '1\n', count: 10000, prefix: '10000\n' },
        expected_output: '10000',
        category: 'large',
      },
      { input: '10\n7 -3 12 0 -8 5 0 0 1 -1\n', expected_output: '4', category: 'random' },
    ],
    difficulty: 'Easy',
    topic: 'Arrays',
    expected_time_complexity: 'O(n)',
    expected_space_complexity: 'O(1)',
  },
  Medium: {
    title: 'First Non-Repeating Character',
    input_format: 'A single line containing the text (may be empty, up to 60000 characters).',
    output_format:
      'A single line: the first character that occurs exactly once, or "-" if no such character exists.',
    constraints: 'The line length is at most 60000 characters; any printable character may appear.',
    expected_behaviour:
      'Count occurrences of every character, then scan the line from the beginning and output the ' +
      'first character whose count is 1, otherwise output "-".',
    intended_approach:
      'Two passes: build a frequency table over the whole line, then scan from index 0 and return ' +
      'the first character with frequency 1.',
    reference_solution: `#include <iostream>
#include <string>
using namespace std;

int main() {
    string s;
    getline(cin, s);
    int freq[256] = {0};
    for (int i = 0; i < (int)s.size(); i++) {
        freq[(unsigned char)s[i]]++;
    }
    for (int i = 0; i < (int)s.size(); i++) {
        if (freq[(unsigned char)s[i]] == 1) {
            cout << s[i] << endl;
            return 0;
        }
    }
    cout << "-" << endl;
    return 0;
}
`,
    visible_test_cases: [
      { input: 'stream\n', expected_output: 's', category: 'normal' },
      { input: 'aabb\n', expected_output: '-', category: 'normal' },
    ],
    hidden_test_cases: [
      { input: 'z\n', expected_output: 'z', category: 'boundary' },
      { input: '\n', expected_output: '-', category: 'empty' },
      { input: 'abcab\n', expected_output: 'c', category: 'duplicates' },
      { input: 'aAbBcC\n', expected_output: 'a', category: 'random' },
      {
        generator: {
          gen: 'repeat',
          line: 'a',
          count: 49974,
          prefix: 'abcdefghijklmnopqrstuvwxyz',
          suffix: '\n',
        },
        expected_output: 'b',
        category: 'large',
      },
    ],
    difficulty: 'Medium',
    topic: 'Strings',
    expected_time_complexity: 'O(len)',
    expected_space_complexity: 'O(1) (fixed 256-entry table)',
  },
  Hard: {
    title: 'Count Subarrays with a Target Sum',
    input_format:
      'The first line contains two integers n and k (1 <= n <= 100000, |k| <= 10^9). The second ' +
      'line contains n integers separated by spaces (each with absolute value up to 10^9). ' +
      'A special case: n = 0 means there are no elements.',
    output_format: 'A single line containing one integer: the number of contiguous subarrays with sum k.',
    constraints:
      '1 <= n <= 100000; |k| <= 10^9; |a[i]| <= 10^9. Use 64-bit arithmetic for prefix sums and counts.',
    expected_behaviour:
      'Count all pairs (i, j) with i < j such that a[i] + ... + a[j-1] == k. Subarrays starting at ' +
      'index 0 must be counted too.',
    intended_approach:
      'Prefix sums with a hash map of seen prefix counts. Crucially, seed the map with the empty ' +
      'prefix — prefix[0] = 1 (it occurred exactly once) — so subarrays starting at index 0 are ' +
      'counted: when cur - k equals an earlier prefix sum, every earlier occurrence completes a ' +
      'valid subarray.',
    reference_solution: `#include <iostream>
#include <vector>
#include <unordered_map>
using namespace std;

int main() {
    long long n, k;
    if (!(cin >> n >> k)) return 0;
    vector<long long> a(n);
    for (long long i = 0; i < n; i++) cin >> a[i];
    unordered_map<long long, int> prefix;
    prefix[0] = 1;
    long long cur = 0;
    long long count = 0;
    for (long long i = 0; i < n; i++) {
        cur += a[i];
        auto it = prefix.find(cur - k);
        if (it != prefix.end()) count += it->second;
        prefix[cur]++;
    }
    cout << count << endl;
    return 0;
}
`,
    visible_test_cases: [
      { input: '5 3\n1 2 3 -3 3\n', expected_output: '5', category: 'normal' },
      { input: '3 0\n1 -1 0\n', expected_output: '3', category: 'normal' },
    ],
    hidden_test_cases: [
      { input: '1 5\n5\n', expected_output: '1', category: 'boundary' },
      { input: '0 3\n', expected_output: '0', category: 'empty' },
      { input: '4 2\n1 1 1 1\n', expected_output: '3', category: 'duplicates' },
      { input: '5 -1\n-1 -2 -3 -4 -5\n', expected_output: '1', category: 'negative' },
      {
        generator: { gen: 'repeat', line: '1\n', count: 1000, prefix: '1000 500\n' },
        expected_output: '501',
        category: 'large',
      },
      { input: '7 4\n2 -1 2 1 -1 2 3\n', expected_output: '3', category: 'random' },
    ],
    difficulty: 'Hard',
    topic: 'Hash maps',
    expected_time_complexity: 'O(n)',
    expected_space_complexity: 'O(n)',
  },
};

/** Clean statement (coding type): no mention of any starter code. */
const CODING_STATEMENT: Record<Difficulty, string> = {
  Easy: 'You are given a sequence of n integers. Count how many of them are strictly positive ' +
    '(greater than zero) and print that count.',
  Medium: 'Given a single line of text, find the first character that appears exactly once in it. ' +
    'If every character repeats, print "-".',
  Hard: 'Given n integers (which may be negative) and a target k, count the number of contiguous ' +
    'subarrays whose sum equals exactly k.',
};

/** Debugging statement: tells the candidate a buggy starter is provided. */
const DEBUGGING_STATEMENT: Record<Difficulty, string> = {
  Easy: 'You are given a sequence of n integers. Count how many of them are strictly positive ' +
    '(greater than zero) and print that count. The provided starter code is buggy: it compiles ' +
    'and runs, but its answer is wrong for some inputs. Find and fix the bug.',
  Medium: 'Given a single line of text, find the first character that appears exactly once in it. ' +
    'If every character repeats, print "-". The provided starter code is buggy: it compiles and ' +
    'runs, but it gives wrong answers when the answer is the very first character of the line. ' +
    'Find and fix the bug.',
  Hard: 'Given n integers (which may be negative) and a target k, count the number of contiguous ' +
    'subarrays whose sum equals exactly k. The provided starter code is buggy: it compiles and ' +
    'runs, but it undercounts because it misses subarrays that start at the first element. ' +
    'Find and fix the bug.',
};

/** Buggy starters (debugging type): compile, run, but print wrong output. */
const BUGGY_STARTER: Record<Difficulty, string> = {
  Easy: `#include <iostream>
using namespace std;

int main() {
    int n;
    if (!(cin >> n)) return 0;
    int count = 0;
    for (int i = 0; i < n; i++) {
        int x;
        cin >> x;
        if (x >= 0) {
            count++;
        }
    }
    cout << count << endl;
    return 0;
}
`,
  Medium: `#include <iostream>
#include <string>
using namespace std;

int main() {
    string s;
    getline(cin, s);
    int freq[256] = {0};
    for (int i = 0; i < (int)s.size(); i++) {
        freq[(unsigned char)s[i]]++;
    }
    for (int i = 1; i < (int)s.size(); i++) {
        if (freq[(unsigned char)s[i]] == 1) {
            cout << s[i] << endl;
            return 0;
        }
    }
    cout << "-" << endl;
    return 0;
}
`,
  Hard: `#include <iostream>
#include <vector>
#include <unordered_map>
using namespace std;

int main() {
    long long n, k;
    if (!(cin >> n >> k)) return 0;
    vector<long long> a(n);
    for (long long i = 0; i < n; i++) cin >> a[i];
    unordered_map<long long, int> prefix;
    long long cur = 0;
    long long count = 0;
    for (long long i = 0; i < n; i++) {
        cur += a[i];
        auto it = prefix.find(cur - k);
        if (it != prefix.end()) count += it->second;
        prefix[cur]++;
    }
    cout << count << endl;
    return 0;
}
`,
};

/** Bug explanations (debugging type): revealed to the candidate only after the assessment. */
const BUG_EXPLANATIONS: Record<Difficulty, { description: string; fix: string }[]> = {
  Easy: [
    {
      description:
        'The condition uses x >= 0, which also counts zeros as positive. "Strictly positive" means x > 0.',
      fix: 'Change the comparison from x >= 0 to x > 0.',
    },
  ],
  Medium: [
    {
      description:
        'The scan loop starts at i = 1, so the first character of the line is never checked. ' +
        'When the first character is the unique one (e.g. "stream" -> s), the wrong answer is produced.',
      fix: 'Start the scan loop at i = 0.',
    },
  ],
  Hard: [
    {
      description:
        'The prefix-sum hash map never contains the empty-prefix value 0 with its correct count. ' +
        'Subarrays starting at index 0 correspond to the pair (0, cur), so they are never counted.',
      fix: 'Seed the map with the empty prefix before the loop: prefix[0] = 1 (it occurred exactly once — using 0 here would insert a count of zero and still miss those subarrays).',
    },
  ],
};

export function stubQuestion(
  difficulty: Difficulty,
  type: AssessmentType = 'coding',
): GeneratedQuestionRaw {
  const base = BASE[difficulty];
  const question: GeneratedQuestionRaw =
    type === 'debugging'
      ? {
          ...base,
          problem_statement: DEBUGGING_STATEMENT[difficulty],
          buggy_starter_code: BUGGY_STARTER[difficulty],
          bug_explanations: BUG_EXPLANATIONS[difficulty],
        }
      : { ...base, problem_statement: CODING_STATEMENT[difficulty] };
  return JSON.parse(JSON.stringify(question)) as GeneratedQuestionRaw;
}