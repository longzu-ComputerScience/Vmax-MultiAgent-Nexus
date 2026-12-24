import { z } from 'zod';

export const name = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/);
const text = z.string().trim().min(1).max(24000);
const path = z.string().min(1).max(180);
const provider = z.enum(['codex', 'claude']);
export const roles = ['research', 'implement', 'review'] as const;
export type Role = (typeof roles)[number];
export type Provider = z.infer<typeof provider>;
const effort = z.enum(['low', 'medium', 'high', 'xhigh']);
// Included in the subscriptions without usage credits. Fable can bill to credits, so it is absent.
// gpt-6.3-astra: included usage on ChatGPT Business seats (help.openai.com article 12003714, read
// 2026-12-19), default in this account's model/list, needs codex-cli 0.177.1 or later.
export const models: Record<Provider, string[]> = {
  codex: ['gpt-6.2-sol', 'gpt-6-luna', 'gpt-6.3-astra'],
  claude: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5', 'claude-opus-5-6', 'claude-sonnet-5-6'],
};
const profile = { runtime: provider.optional(), model: name.optional(), effort: effort.optional() };
const command = z.strictObject({
  argv: z.array(z.string().min(1).max(2048)).min(1).max(48),
  timeoutSeconds: z.int().positive().max(3600).optional(),
  metric: z
    .strictObject({ key: name, direction: z.enum(['maximize', 'minimize']), target: z.number() })
    .optional(),
});
export const restrictions = z.strictObject({
  checkout: z.boolean().optional(),
  // false: goals of this project never commit, also when a brief asks for it.
  commit: z.boolean().optional(),
  panel: z.boolean().optional(),
  native: z.boolean().optional(),
  web: z.boolean().optional(),
  tools: z.array(z.string().min(1)).optional(),
  checks: z.record(name, command).optional(),
  // The folder agent sessions are open in when that is not the repository itself, and the folders
  // of it, outside the repository, that agents may write to.
  workspace: z.string().min(1).max(400).optional(),
  folders: z.array(path).max(32).optional(),
  providers: z.array(provider).min(1).optional(),
  protected: z.array(path).optional(),
  read: z.array(path).optional(),
  write: z.array(path).optional(),
  sources: z.array(z.string()).optional(),
  approval: z.boolean().optional(),
  maxRounds: z.int().min(1).max(8).optional(),
  maxCalls: z.int().min(1).max(20).optional(),
  minutes: z.int().min(1).max(240).optional(),
  // Percent of a quota window. Optional: without it only a used up window stops work.
  maxUsage: z.int().min(1).max(100).optional(),
});
export type Policy = z.infer<typeof restrictions>;

export const briefSchema = z.strictObject({
  objective: text,
  surface: z.enum(['auto', 'panel', 'headless']).optional(),
  place: z.enum(['auto', 'checkout', 'worktree']).optional(),
  panelSession: z.uuid().optional(),
  ...profile,
  route: z.enum(['research', 'execute', 'research_execute', 'iterate']).optional(),
  risk: z.enum(['routine', 'complex', 'performance', 'ml', 'high']).default('routine'),
  review: z.boolean().optional(),
  steps: z
    .array(z.strictObject({ role: z.enum(roles), ...profile, instruction: text.optional() }))
    .min(1)
    .max(3)
    .optional(),
  acceptance: z
    .strictObject({
      criteria: text.optional(),
      commands: z.array(name).max(16).default([]),
      protected: z.array(path).default([]),
    })
    .prefault({}),
  files: z.array(path).max(64).default([]),
  // Only when the user asked for a commit: true, or the commit message.
  commit: z.union([z.boolean(), text]).optional(),
  policy: restrictions.omit({ checks: true, tools: true, native: true, workspace: true, folders: true }).default({}),
  job: z.strictObject({ id: name, timeoutSeconds: z.int().positive().max(86400) }).optional(),
  maxFixes: z.int().min(0).max(6).default(2),
  stagnation: z.int().min(1).max(4).default(2),
  session: z.enum(['auto', 'new', 'fork']).default('auto'),
});
export type Brief = z.infer<typeof briefSchema>;
export function parseBrief(raw: unknown) {
  if (raw && typeof raw === 'object' && 'checks' in raw)
    throw Error(
      '0.1 checks retired. Register named argv checks in project policy and use acceptance.commands with their names',
    );
  return briefSchema.parse(raw);
}
