import { z } from 'zod';
import { DEFAULT_CONFIG, DEFAULT_LLM_SETTINGS } from './types.js';
import { MAX_GENERATOR_COUNT } from './generators.js';

const testCategorySchema = z.enum([
  'normal',
  'boundary',
  'empty',
  'duplicates',
  'large',
  'negative',
  'random',
]);

/**
 * Compact generator specs for LARGE test inputs — the harness expands them
 * deterministically (shared/generators.ts) so a 100k-element test never costs
 * LLM output tokens. `prefix`/`suffix` carry the framing lines (e.g. the `n`
 * header) around the generated body.
 */
export const testGeneratorSchema = z.union([
  z.object({
    gen: z.literal('repeat'),
    line: z.string().min(1).max(200),
    count: z.number().int().min(1).max(MAX_GENERATOR_COUNT),
    prefix: z.string().max(200).optional(),
    suffix: z.string().max(200).optional(),
  }),
  z.object({
    gen: z.literal('seq'),
    from: z.number().int(),
    to: z.number().int(),
    sep: z.enum([' ', '\n']).optional(),
    prefix: z.string().max(200).optional(),
    suffix: z.string().max(200).optional(),
  }),
  z.object({
    gen: z.literal('random'),
    seed: z.number().int(),
    count: z.number().int().min(1).max(MAX_GENERATOR_COUNT),
    min: z.number().int(),
    max: z.number().int(),
    sep: z.enum([' ', '\n']).optional(),
    prefix: z.string().max(200).optional(),
    suffix: z.string().max(200).optional(),
  }),
]);

/**
 * A generated test case: EXACTLY one of `input` (small literal, ≤ 2000 chars,
 * enforced in validateGeneratedQuestion) or `generator` (large tests). Legacy
 * and literal-only payloads keep working unchanged.
 */
export const generatedTestCaseSchema = z
  .object({
    input: z.string().optional(),
    generator: testGeneratorSchema.optional(),
    expected_output: z.string(),
    category: testCategorySchema.optional().default('normal'),
  })
  .refine((t) => (t.input == null) !== (t.generator == null), {
    message:
      'each test case must carry exactly one of "input" (small literal) or "generator" (large tests)',
  });

/**
 * Strict schema for the question JSON produced by the LLM. The base shape is a
 * CLEAN programming challenge: statement, tests and the reference solution.
 * For `type: 'debugging'` the model must ALSO return `buggy_starter_code` and
 * `bug_explanations` (enforced in code, since zod cannot branch on the config
 * type here); for `type: 'coding'` those fields are absent. Field names mirror
 * the spec; snake_case is what we ask the model for.
 */
export const generatedQuestionSchema = z.object({
  title: z.string().min(3),
  problem_statement: z.string().min(20),
  input_format: z.string().min(3),
  output_format: z.string().min(3),
  constraints: z.string().min(3),
  expected_behaviour: z.string().min(10),
  intended_approach: z.string().min(10),
  reference_solution: z.string().min(20),
  visible_test_cases: z.array(generatedTestCaseSchema).min(1),
  hidden_test_cases: z.array(generatedTestCaseSchema).min(1),
  difficulty: z.enum(['Easy', 'Medium', 'Hard']),
  topic: z.string().min(2),
  expected_time_complexity: z.string().min(2),
  expected_space_complexity: z.string().min(2),
  // Present only for debugging-type questions; required + non-empty for them,
  // ignored for coding-type. Validated in validateGeneratedQuestion().
  buggy_starter_code: z.string().optional(),
  bug_explanations: z
    .array(z.object({ description: z.string().min(5), fix: z.string().min(5) }))
    .optional(),
});

export type GeneratedQuestionRaw = z.infer<typeof generatedQuestionSchema>;

/**
 * Stage-1 "ideation" output: the question's CONCEPT only — no code, no tests.
 * Stage 2 realizes exactly this blueprint as a full question.
 */
export const blueprintSchema = z.object({
  title: z.string().min(3),
  topic: z.string().min(2),
  problem_idea: z.string().min(20),
  intended_approach: z.string().min(10),
  difficulty: z.enum(['Easy', 'Medium', 'Hard']),
  // Debugging-type blueprints also name the logical bug the starter will carry
  // (enforced in code for type:'debugging'; absent for coding).
  bug_nature: z.string().min(10).optional(),
});

export type QuestionBlueprint = z.infer<typeof blueprintSchema>;

export const assessmentConfigSchema = z.object({
  type: z.enum(['debugging', 'coding']).default(DEFAULT_CONFIG.type),
  difficulty: z.enum(['Easy', 'Medium', 'Hard']).default(DEFAULT_CONFIG.difficulty),
  language: z.literal('cpp17').default('cpp17'),
  topic: z.string().min(1).default(DEFAULT_CONFIG.topic),
  visibleCount: z.number().int().min(1).max(10).default(DEFAULT_CONFIG.visibleCount),
  hiddenCount: z.number().int().min(5).max(10).default(DEFAULT_CONFIG.hiddenCount),
  durationMin: z.number().int().min(5).max(120).default(DEFAULT_CONFIG.durationMin),
  maxAttempts: z.number().int().min(1).max(5).default(DEFAULT_CONFIG.maxAttempts),
  hintsEnabled: z.boolean().default(DEFAULT_CONFIG.hintsEnabled),
  aiAssistanceEnabled: z.boolean().default(DEFAULT_CONFIG.aiAssistanceEnabled),
  aiAssistanceMode: z
    .enum(['reference', 'collaborative'])
    .default(DEFAULT_CONFIG.aiAssistanceMode),
  aiTokenBudget: z.number().int().min(1_000).max(500_000).default(DEFAULT_CONFIG.aiTokenBudget),
  aiMaxOutputTokens: z.number().int().min(128).max(8_192).default(DEFAULT_CONFIG.aiMaxOutputTokens),
  aiMaxRequests: z.number().int().min(1).max(200).default(DEFAULT_CONFIG.aiMaxRequests),
  aiReasoningLevel: z
    .enum(['off', 'minimal', 'low', 'high', 'xhigh'])
    .default(DEFAULT_CONFIG.aiReasoningLevel),
  revealHiddenAfter: z.boolean().default(DEFAULT_CONFIG.revealHiddenAfter),
});

export const llmSettingsSchema = z.object({
  provider: z.enum(['openai', 'anthropic', 'stub']),
  host: z.string(),
  port: z.string(),
  baseUrl: z.string(),
  model: z.string(),
  apiKey: z.string(),
  timeoutMs: z.number().int().min(5000).max(600000),
  maxTokens: z.number().int().min(256).max(64000),
  temperature: z.number().min(0).max(2),
  reasoningEffort: z.string(),
});

/** What the frontend may see about LLM settings (never the raw key). */
export const publicLlmSettingsSchema = llmSettingsSchema
  .omit({ apiKey: true })
  .extend({ apiKeySet: z.boolean() });

export type AssessmentConfigInput = z.input<typeof assessmentConfigSchema>;
export type PublicLlmSettings = z.infer<typeof publicLlmSettingsSchema>;

export function parseConfig(input: unknown) {
  return assessmentConfigSchema.parse(input ?? {});
}

export function parseLlmSettings(input: unknown) {
  return llmSettingsSchema.parse({ ...DEFAULT_LLM_SETTINGS, ...(input as object) });
}