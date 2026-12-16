// Archived 0.1 decision experiments, excluded from the runtime.
import { z } from 'zod';
import { name } from '../../src/contracts.ts';
const text = z.string().trim().min(1).max(4000);
export const reviewSchema = z.strictObject({
  verdict: z.enum(['accept', 'reject', 'accept_with_caveats']),
  intent_met: z.boolean(),
  concerns: z.array(text).max(8),
  evidence: z.array(text).min(1).max(8),
  verificationId: name,
});
export type Review = z.infer<typeof reviewSchema>;
export type Measurement = {
  name: string;
  direction: 'minimize' | 'maximize' | 'boolean';
  value: number | boolean;
  target: number | boolean;
};
export type Verification = {
  id: string;
  candidate: string;
  passed: boolean;
  summary: string;
  measurements: Measurement[];
  details?: unknown[];
};
export function meets(m: Measurement) {
  if (m.direction === 'boolean') return m.value === true && m.target === true;
  if (!Number.isFinite(m.value) || !Number.isFinite(m.target)) return false;
  return m.direction === 'maximize' ? m.value >= m.target : m.direction === 'minimize' && m.value <= m.target;
}
export function validPass(v: Partial<Verification>) {
  return (
    !!v.id &&
    !!v.candidate &&
    v.passed === true &&
    !!v.summary?.trim() &&
    !!v.measurements?.length &&
    v.measurements.every(meets)
  );
}
type Idea = {
  id: string;
  hypothesis: string;
  change: string;
  metric: string;
  decision_rule: string;
  est_cost?: string;
  info_value?: string;
  repeatOf?: string;
  reason?: string;
  stale?: boolean;
};
type Round = { productive: boolean; strategyReview?: boolean; batchSize?: number };
type History = {
  experiments?: Idea[];
  rounds?: Round[];
  rejectedPlans?: number;
  rejectedCompletions?: number;
};
const tokens = (s: string) =>
  new Set(
    s
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{N}_.]{3,}/gu),
  );
export function similarity(a: string, b: string) {
  if (a.trim() && a.trim().toLowerCase() === b.trim().toLowerCase()) return 1;
  const left = tokens(a),
    right = tokens(b);
  const common = [...left].filter((t) => right.has(t)).length;
  return common / (left.size + right.size - common || 1);
}
const fingerprint = (e: Idea) => `${e.hypothesis} ${e.change}`;
export function reviewPlan(
  plan: { decision: string; batch?: Idea[]; evidence_used?: { ref: string; claim: string }[] },
  ledger: History,
  cfg: { knownRefs?: string[] } = {},
) {
  const issues: string[] = [],
    hints: string[] = [];
  const prior = ledger.experiments ?? [];
  const batch = plan.batch ?? [];
  const seen = [...prior];
  const items = batch.map((e) => {
    const missing = (['id', 'hypothesis', 'change', 'metric', 'decision_rule', 'info_value'] as const).filter(
      (k) => !e[k]?.trim(),
    );
    if (missing.length) issues.push(`${e.id}: missing ${missing.join(', ')}`);
    if (seen.some((p) => p.id === e.id)) issues.push('id already used: ' + e.id);
    const match = seen
      .map((p) => ({ p, score: similarity(fingerprint(e), fingerprint(p)) }))
      .sort((a, b) => b.score - a.score)[0];
    const best = match?.score ?? 0;
    const repeat = e.repeatOf && prior.find((p) => p.id === e.repeatOf);
    const justified =
      !!repeat &&
      (e.reason?.trim().length ?? 0) >= 10 &&
      !!plan.evidence_used?.some((c) => c.ref === e.repeatOf);
    if (repeat && seen.slice(prior.length).some((p) => p.repeatOf === e.repeatOf))
      issues.push(e.id + ': repeated replication in same batch');
    if (e.repeatOf && !justified)
      issues.push(e.id + ': give prior reference, citation and replication reason');
    const dupOf = match?.p.id;
    const duplicate = best >= 0.75;
    const possibleDup = !duplicate && best >= 0.4;
    const difference = e.info_value?.toLowerCase().split('differs from ' + dupOf?.toLowerCase())[1];
    if (duplicate && !(justified && e.repeatOf === dupOf))
      issues.push(`${e.id}: near-duplicate of ${dupOf}; cite repeatOf and reason or reuse result`);
    else if (possibleDup && !justified && (!difference || difference.trim().length < 8))
      issues.push(`${e.id}: possible repeat; explain "differs from ${dupOf}" in info_value`);
    seen.push(e);
    return { id: e.id, missing, duplicate, possibleDup, dupOf, similarity: best };
  });
  if ((plan.decision === 'continue') !== !!items.length)
    issues.push('decision and experiment batch disagree');
  const refs = plan.evidence_used ?? [];
  if (
    prior.some((e) => !e.stale) &&
    !refs.some((c) => prior.some((e) => e.id === c.ref && !e.stale) && c.claim?.trim())
  )
    issues.push('no evidence cited from valid prior results');
  if (
    prior.length &&
    prior.every((e) => e.stale) &&
    !refs.some((c) => c.claim?.trim() && !prior.some((e) => e.id === c.ref))
  )
    issues.push('stale ledger requires current evidence');
  if (cfg.knownRefs && refs.some((c) => !cfg.knownRefs!.includes(c.ref)))
    issues.push('unknown evidence reference');
  const last = ledger.rounds?.slice(-2);
  if (
    batch.length === 1 &&
    batch[0].est_cost === 'low' &&
    last?.length === 2 &&
    last.every((r) => r.batchSize === 1)
  )
    hints.push('Consider batching independent low-cost experiments');
  return {
    accept: !issues.length,
    issues,
    hints,
    items,
    runnable: issues.length ? [] : batch.map((e) => e.id),
  };
}
type Claim = {
  id: string;
  status: string;
  metrics?: unknown[];
  artifacts?: { path: string }[];
  files?: unknown[];
};
export function reviewReport(
  report: { experiments: Claim[] },
  ids: string[],
  checks: { protectedTouched?: string[]; exists?: (p: string) => boolean } = {},
) {
  const issues: string[] = [];
  for (const id of ids)
    if (report.experiments.filter((e) => e.id === id).length !== 1)
      issues.push(id + ': missing or duplicate');
  for (const e of report.experiments) {
    if (!ids.includes(e.id)) issues.push('unexpected experiment ' + e.id);
    if (e.status === 'done' && !(e.files?.length || e.metrics?.length))
      issues.push(e.id + ': missing result');
    if (e.status !== 'done' && e.files?.length) issues.push(e.id + ': changes for incomplete experiment');
    for (const a of e.artifacts ?? [])
      if (!checks.exists?.(a.path)) issues.push('artifact missing: ' + a.path);
  }
  if (checks.protectedTouched?.length) issues.push('protected paths modified');
  return { ok: !issues.length, issues };
}
export function assessRound({
  verifyBefore,
  verifyAfter,
  reportReview,
  verified = [],
}: {
  verifyBefore?: Partial<Verification>;
  verifyAfter?: Partial<Verification>;
  reportReview?: { ok: boolean };
  verified?: { id: string; candidate: string; novel: boolean; stale: boolean; informative: boolean }[];
}) {
  const before = verifyBefore?.measurements ?? [],
    after = verifyAfter?.measurements ?? [];
  const trustworthy = reportReview?.ok === true && !!verifyAfter?.id && !!verifyAfter.candidate;
  const comparable =
    before.length > 0 &&
    before.length === after.length &&
    after.every(
      (m, i) =>
        m.name === before[i].name && m.direction === before[i].direction && m.target === before[i].target,
    );
  const deltas = after.map(
    (m, i) => (Number(m.value) - Number(before[i]?.value)) * (m.direction === 'minimize' ? -1 : 1),
  );
  const objectiveImproved =
    trustworthy &&
    comparable &&
    verifyBefore?.candidate !== verifyAfter.candidate &&
    deltas.every((d) => d >= 0) &&
    deltas.some((d, i) =>
      /\.(cold|warm)Ms$/.test(before[i].name)
        ? d > Math.max(0.05, Number(before[i].value) * 0.05) ||
          (d > 0 && !meets(before[i]) && meets(after[i]))
        : d > 0,
    );
  const newInfo = trustworthy
    ? verified.filter(
        (e) =>
          e.id === verifyAfter.id &&
          e.candidate === verifyAfter.candidate &&
          e.novel &&
          !e.stale &&
          e.informative,
      ).length
    : 0;
  return { productive: objectiveImproved || newInfo > 0, objectiveImproved, newInfo, trustworthy };
}

type Decision = { state: string; why: string; feedback?: string[]; caveats?: string[] };
export function decide({
  goal,
  ledger,
  plan,
  planReview,
  verify,
  budget,
  completionReview,
  reportReview,
}: {
  goal: { cancelRequested?: boolean; completionReview?: boolean; stagnationRounds?: number };
  ledger: History;
  plan?: { decision: string; rationale?: string };
  planReview?: { accept: boolean; issues: string[] };
  verify?: Partial<Verification>;
  budget: {
    roundsUsed: number;
    maxRounds: number;
    quotaExhausted?: boolean;
    blocker?: string;
    needsApproval?: string;
    expired?: boolean;
  };
  completionReview?: Review;
  reportReview?: { ok: boolean };
}): Decision {
  if (goal.cancelRequested) return { state: 'CANCELLED', why: 'cancel requested' };
  if (budget.blocker || reportReview?.ok === false)
    return { state: 'BLOCKED', why: budget.blocker || 'invalid report' };
  if (budget.needsApproval || plan?.decision === 'needs_user')
    return {
      state: 'AWAITING_APPROVAL',
      why: budget.needsApproval || plan?.rationale || 'decision required',
    };
  if (budget.expired || budget.quotaExhausted || budget.roundsUsed >= budget.maxRounds)
    return { state: 'EXHAUSTED', why: 'budget exhausted' };
  if (planReview && !planReview.accept)
    return { state: ledger.rejectedPlans ? 'STAGNATED' : 'REVISE_PLAN', why: planReview.issues.join(', ') };
  if (plan?.decision === 'stop_no_viable_direction')
    return { state: 'STAGNATED', why: plan.rationale || 'no viable direction' };
  if (verify?.passed || completionReview !== undefined) {
    if (!verify || !validPass(verify))
      return { state: 'BLOCKED', why: 'missing or inconsistent verification' };
    if (completionReview === undefined && goal.completionReview !== false)
      return { state: 'COMPLETION_REVIEW', why: 'check intent against evidence' };
    if (completionReview !== undefined) {
      const r = reviewSchema.safeParse(completionReview);
      if (
        !r.success ||
        r.data.verificationId !== verify.id ||
        r.data.intent_met !== (r.data.verdict !== 'reject') ||
        (r.data.verdict === 'accept') !== !r.data.concerns.length
      )
        return { state: 'BLOCKED', why: 'inconsistent or incomplete completion review' };
      if (r.data.verdict === 'reject')
        return {
          state: ledger.rejectedCompletions ? 'STAGNATED' : 'CONTINUE',
          why: 'intent rejected: ' + r.data.concerns.join(', '),
          feedback: r.data.concerns,
        };
    }
    return { state: 'COMPLETED', why: verify.summary!, caveats: completionReview?.concerns };
  }
  let inactive = 0;
  for (const r of [...(ledger.rounds ?? [])].reverse()) {
    if (r.productive) break;
    if (r.strategyReview) return { state: 'STAGNATED', why: 'no verified progress after strategy review' };
    inactive++;
  }
  if (inactive >= (goal.stagnationRounds ?? 2))
    return { state: 'STRATEGY_REVIEW', why: 'no verified progress' };
  return { state: 'CONTINUE', why: 'acceptance pending' };
}
