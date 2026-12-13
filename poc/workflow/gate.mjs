// Decision gate: deterministic checks the Hub owns. It never trusts an agent's claim of success;
// COMPLETED requires the Hub's own verification command to pass.
// Pure functions over (goal, ledger, plan|report, verification) so they are unit-testable.

const tokens = (s) => new Set(String(s).toLowerCase().replace(/[^a-z0-9_.]+/g, ' ').split(' ').filter((w) => w.length > 2));
export function similarity(a, b) {
  const A = tokens(a), B = tokens(b);
  if (!A.size || !B.size) return 0;
  let inter = 0; for (const w of A) if (B.has(w)) inter++;
  return inter / (A.size + B.size - inter);
}
const fingerprint = (e) => `${e.hypothesis} ${e.change}`;

// --- plan review: reject handoffs that lack grounds or repeat finished work ---
export function reviewPlan(plan, ledger, cfg = {}) {
  const dupThreshold = cfg.dupThreshold ?? 0.75;
  const issues = [];
  const prior = ledger.experiments || [];
  const items = (plan.batch || []).map((e) => {
    const missing = ['hypothesis', 'change', 'metric', 'decision_rule'].filter((k) => !String(e[k] || '').trim());
    let dupOf = null, best = 0;
    for (const p of prior) { const s = similarity(fingerprint(e), fingerprint(p)); if (s > best) { best = s; dupOf = p.id; } }
    const duplicate = best >= dupThreshold;
    if (missing.length) issues.push(`${e.id}: missing ${missing.join(', ')}`);
    if (duplicate) issues.push(`${e.id}: near-duplicate of ${dupOf} (similarity ${best.toFixed(2)}); reuse its result or explain what differs`);
    // Lexical similarity only catches near-verbatim repeats (a measured paraphrase scores ~0.5). The middle band is
    // returned to A as a question rather than blocked; semantic duplicates are left to the roles that read the ledger.
    const possibleDup = !duplicate && best >= (cfg.possibleDupThreshold ?? 0.4) && !/differs from/i.test(e.info_value || '');
    if (possibleDup) issues.push(`${e.id}: possibly repeats ${dupOf} (similarity ${best.toFixed(2)}); state in info_value how it "differs from ${dupOf}"`);
    return { id: e.id, missing, duplicate, possibleDup, dupOf: duplicate || possibleDup ? dupOf : null, similarity: +best.toFixed(2) };
  });
  if (plan.decision === 'continue' && !items.length) issues.push('decision=continue with an empty batch');
  if (plan.decision === 'continue' && !(plan.evidence_used || []).length && prior.length) issues.push('no evidence cited although prior results exist');
  const fresh = items.filter((i) => !i.duplicate && !i.possibleDup && !i.missing.length);
  // Batching hint (not a block): several rounds of single, cheap experiments suggest the work could be grouped.
  const recentSingles = (ledger.rounds || []).slice(-2).every((r) => r.batchSize === 1);
  const hints = [];
  if (plan.batch?.length === 1 && plan.batch[0].est_cost === 'low' && recentSingles && (ledger.rounds || []).length >= 2)
    hints.push('three consecutive single low-cost experiments: consider batching independent experiments in one handoff');
  const accept = plan.decision !== 'continue' || fresh.length > 0;
  return { accept, issues, hints, items, runnable: fresh.map((f) => f.id) };
}

// --- report review: claims vs. what the Hub can check ---
export function reviewReport(report, planIds, checks = {}) {
  const issues = [];
  const ids = new Set((report.experiments || []).map((e) => e.id));
  for (const id of planIds) if (!ids.has(id)) issues.push(`${id}: not reported`);
  for (const e of report.experiments || []) {
    if (e.status === 'done' && !(e.metrics || []).length) issues.push(`${e.id}: marked done without metrics`);
    for (const a of e.artifacts || []) {
      const path = typeof a === 'string' ? a : a.path;
      if (checks.exists && !checks.exists(path)) issues.push(`${e.id}: artifact missing: ${path}`);
    }
  }
  if (checks.protectedTouched?.length) issues.push(`protected paths modified: ${checks.protectedTouched.join(', ')}`);
  return { ok: !issues.length, issues };
}

// --- progress and stopping ---
// A round is productive if the Hub-verified objective improved, or it produced new, non-duplicate verified information
// (an experiment done with metrics, including a refutation). Activity alone (messages, lines of code) does not count.
export function assessRound({ verifyBefore, verifyAfter, report, planReview, reportReview }) {
  const objectiveImproved = verifyAfter && verifyBefore && verifyAfter.score < verifyBefore.score; // lower is better
  const newInfo = (report?.experiments || []).filter((e) => e.status === 'done' && (e.metrics || []).length && planReview.runnable.includes(e.id)).length;
  const trustworthy = reportReview ? reportReview.ok : true;
  return { productive: trustworthy && (Boolean(objectiveImproved) || newInfo > 0), objectiveImproved: Boolean(objectiveImproved), newInfo, trustworthy };
}

// Terminal-state decision. Order matters: hard facts first, agent opinions last.
// A passing check is necessary but not sufficient: in a live run the check passed while the change moved the work
// outside the measured region. Unless the goal opts out, one fresh-context completion review decides intent.
export function decide({ goal, ledger, plan, planReview, verify, budget, completionReview }) {
  if (goal.cancelRequested) return { state: 'CANCELLED', why: 'user requested cancel' };
  if (verify?.passed) {
    if (goal.completionReview === false) return { state: 'COMPLETED', why: 'Hub verification passed: ' + verify.summary };
    if (!completionReview) return { state: 'COMPLETION_REVIEW', why: 'verification passed; checking intent before completing' };
    if (completionReview.verdict === 'reject') {
      return (ledger.rejectedCompletions || 0) >= 1
        ? { state: 'AWAITING_APPROVAL', why: 'check passes but reviewer rejected intent twice: ' + completionReview.concerns.join('; ') }
        : { state: 'CONTINUE', why: 'reviewer rejected: ' + completionReview.concerns.join('; '), feedback: completionReview.concerns };
    }
    return { state: 'COMPLETED', why: 'Hub verification passed and reviewer accepted: ' + verify.summary, caveats: completionReview.concerns };
  }
  if (budget.blocker) return { state: 'BLOCKED', why: budget.blocker };
  if (budget.needsApproval) return { state: 'AWAITING_APPROVAL', why: budget.needsApproval };
  if (budget.roundsUsed >= budget.maxRounds || budget.quotaExhausted) return { state: 'EXHAUSTED', why: budget.quotaExhausted ? 'subscription quota threshold reached' : `round budget ${budget.maxRounds} used; acceptance not met` };
  if (plan?.decision === 'complete') return { state: 'CONTINUE', why: 'A claimed completion but Hub verification has not passed; returning verification output to A', feedback: verify?.summary };
  if (plan?.decision === 'needs_user') return { state: 'AWAITING_APPROVAL', why: 'A needs a user decision: ' + plan.rationale };
  if (plan?.decision === 'stop_no_viable_direction') return { state: 'STAGNATED', why: 'A found no viable direction: ' + plan.rationale };
  const unproductive = countTrailing(ledger.rounds || [], (r) => !r.productive);
  const reviewed = (ledger.rounds || []).some((r) => r.strategyReview);
  if (planReview && !planReview.accept) {
    return (ledger.rejectedPlans || 0) >= 1
      ? { state: 'STAGNATED', why: 'repeated plans without grounds or duplicating prior work: ' + planReview.issues.join('; ') }
      : { state: 'REVISE_PLAN', why: planReview.issues.join('; ') };
  }
  if (unproductive >= (goal.stagnationRounds ?? 2)) {
    return reviewed ? { state: 'STAGNATED', why: `${unproductive} unproductive rounds after a strategy review` }
      : { state: 'STRATEGY_REVIEW', why: `${unproductive} consecutive rounds without verified progress or new information` };
  }
  return { state: 'CONTINUE', why: 'progressing' };
}
function countTrailing(list, pred) { let n = 0; for (let i = list.length - 1; i >= 0 && pred(list[i]); i--) n++; return n; }
