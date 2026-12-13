import { z } from 'zod';

export const name = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/);
const text = z.string().trim().min(1).max(4000);
const path = z.string().min(1).max(180);
const provider = z.enum(['codex', 'claude']);
export const roles = ['A', 'B', 'review'] as const;
export type Role = (typeof roles)[number];
export const route = z.enum(['research', 'execute', 'research_execute', 'iterate']);
export type Route = z.infer<typeof route>;

export const restrictions = z.strictObject({
  providers: z.array(provider).min(1).optional(),
  protected: z.array(path).optional(),
  read: z.array(path).optional(),
  write: z.array(path).optional(),
  sources: z.array(z.string()).optional(),
  approval: z.boolean().optional(),
  maxRounds: z.int().min(1).max(8).optional(),
  maxCalls: z.int().min(1).max(20).optional(),
  minutes: z.int().min(1).max(240).optional(),
  maxUsage: z.int().min(1).max(80).optional(),
});
export type Policy = z.infer<typeof restrictions>;

const primitive = z.union([z.string().max(1000), z.number(), z.boolean(), z.null()]);
const check = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.enum(['equals', 'contains']), path, value: z.string().min(1).max(12000) }),
  z.strictObject({
    kind: z.literal('function'),
    path,
    cases: z
      .array(
        z.strictObject({
          input: primitive,
          expected: primitive,
        }),
      )
      .min(2)
      .max(100),
    accuracy: z.number().gt(0).max(1).default(1),
    maxColdMs: z.number().positive().optional(),
    maxWarmMs: z.number().positive().optional(),
  }),
]);
export type Check = z.infer<typeof check>;
export const briefSchema = z.strictObject({
  objective: text,
  route: route.optional(),
  risk: z.enum(['routine', 'complex', 'performance', 'ml', 'high']).default('complex'),
  context: z.array(path).max(20).default([]),
  sources: z.array(z.string().max(350)).max(4).default([]),
  files: z.array(path).max(12).default([]),
  checks: z.array(check).max(12).default([]),
  policy: restrictions.default({}),
  prefer: z.partialRecord(z.enum(roles), provider).default({}),
  job: z.strictObject({ id: name, timeoutSeconds: z.int().positive().max(86400) }).optional(),
  maxFixes: z.int().min(0).max(2).default(1),
  stagnation: z.int().min(1).max(4).default(2),
});
export type Brief = z.infer<typeof briefSchema>;
const citation = z.strictObject({ ref: text, claim: text, quote: text });
export const experiment = z.strictObject({
  id: name,
  hypothesis: text,
  change: text,
  metric: text,
  decision_rule: text,
  est_cost: z.enum(['low', 'medium', 'high']),
  info_value: text,
  repeatOf: z.string().max(64),
  reason: z.string().max(500),
});
export type Experiment = z.infer<typeof experiment>;
export const planSchema = z.strictObject({
  decision: z.enum(['continue', 'complete', 'needs_user', 'stop_no_viable_direction']),
  rationale: text,
  uncertainty: text,
  evidence_used: z.array(citation).min(1).max(12),
  batch: z.array(experiment).max(4),
  b_autonomy: z.string().trim().max(4000),
  verdicts: z
    .array(
      z.strictObject({
        experiment_id: name,
        verdict: z.enum(['confirmed', 'refuted', 'inconclusive']),
        reason: text,
      }),
    )
    .max(4),
});
export type Plan = z.infer<typeof planSchema>;
export const reportSchema = z.strictObject({
  observations: text,
  blockers: z.string().max(1000),
  experiments: z
    .array(
      z.strictObject({
        id: name,
        status: z.enum(['done', 'failed', 'skipped']),
        what_was_done: text,
        deviation: z.string().max(1000),
        metrics: z.array(z.strictObject({ name: text, value: z.number(), unit: text })).max(10),
        files: z.array(z.strictObject({ path, content: z.string().max(40000) })).max(12),
      }),
    )
    .min(1)
    .max(4),
});
export type Report = z.infer<typeof reportSchema>;
export const reviewSchema = z.strictObject({
  verdict: z.enum(['accept', 'reject', 'accept_with_caveats']),
  intent_met: z.boolean(),
  concerns: z.array(text).max(8),
  evidence: z.array(text).min(1).max(8),
  verificationId: name,
});
export type Review = z.infer<typeof reviewSchema>;
export const schemas = { A: planSchema, B: reportSchema, review: reviewSchema };
export type Files = Record<string, string>;
