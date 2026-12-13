// Logic tests for the decision gate on synthetic ledgers (simulated data; not evidence of live agent behaviour).
// Run: node --test poc/workflow/
import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewPlan, reviewReport, assessRound, decide, similarity } from './gate.mjs';

const exp = (id, hypothesis, change, extra = {}) => ({ id, hypothesis, change, metric: 'seconds', decision_rule: 'if < 0.15s keep, else revert', est_cost: 'low', info_value: 'x', ...extra });
const ledger = { experiments: [exp('e1', 'A sieve of Eratosthenes is faster than trial division', 'replace trial division with a sieve of Eratosthenes')], rounds: [] };
const pass = { id:'verify1', candidate:'fixture', passed:true, summary:'ok', measurements:[{name:'tests',direction:'boolean',value:true,target:true}] };
const accepted = {verdict:'accept', concerns:[], intent_met:true, evidence:['verified tests'], verificationId:pass.id};
const goal = { stagnationRounds: 2 };
const budget = { roundsUsed: 1, maxRounds: 6 };

test('legacy accuracy scores respect maximize but cannot establish verified progress alone', () => {
  const result = assessRound({ objective: { direction: 'maximize' }, verifyBefore: { score: 0.6 }, verifyAfter: { score: 0.7 } });
  assert.equal(result.objectiveImproved, true);
  assert.equal(result.productive, false);
});

test('similarity: paraphrase lands in the possible-duplicate band, a different idea does not', () => {
  const para = similarity('use a sieve of Eratosthenes instead of trial division', 'replace trial division with a sieve of Eratosthenes');
  assert.ok(para >= 0.4 && para < 0.75, `paraphrase ${para}`);
  assert.ok(similarity('use a sieve of Eratosthenes', 'vectorise with numpy boolean arrays') < 0.2);
});

test('duplicate handoff is detected and rejected when nothing new remains', () => {
  const plan = { decision: 'continue', evidence_used: [{ ref: 'e1', claim: 'x' }], batch: [exp('e2', 'A sieve of Eratosthenes is faster than trial division', 'replace trial division with a sieve of Eratosthenes')] };
  const r = reviewPlan(plan, ledger);
  assert.equal(r.accept, false); assert.match(r.issues[0], /near-duplicate of e1/);
});

test('handoff without decision rule is rejected as ungrounded', () => {
  const plan = { decision: 'continue', evidence_used: [{ ref: 'e1', claim: 'x' }], batch: [exp('e3', 'numpy helps', 'vectorise with numpy', { decision_rule: '' })] };
  const r = reviewPlan(plan, ledger);
  assert.equal(r.accept, false); assert.match(r.issues[0], /missing decision_rule/);
});

test('mixed batch is rejected atomically', () => {
  const plan = { decision: 'continue', evidence_used: [{ ref: 'e1', claim: 'x' }], batch: [exp('e2', 'A sieve of Eratosthenes is faster than trial division', 'replace trial division with a sieve of Eratosthenes'), exp('e4', 'bytearray sieve reduces memory traffic', 'store the sieve in a bytearray and use slice assignment')] };
  const r = reviewPlan(plan, ledger);
  assert.equal(r.accept, false); assert.deepEqual(r.runnable, []);
});

test('paraphrased repeat is sent back unless A states how it differs', () => {
  const para = exp('e6', 'use a sieve of Eratosthenes instead of trial division', 'sieve');
  assert.equal(reviewPlan({ decision: 'continue', evidence_used: [{ ref: 'e1', claim: 'x' }], batch: [para] }, ledger).accept, false);
  const justified = { ...para, info_value: 'differs from e1: segmented sieve for cache locality' };
  assert.equal(reviewPlan({ decision: 'continue', evidence_used: [{ ref: 'e1', claim: 'x' }], batch: [justified] }, ledger).accept, true);
});

test('batching hint after repeated single cheap experiments', () => {
  const l = { ...ledger, rounds: [{ batchSize: 1 }, { batchSize: 1 }] };
  const r = reviewPlan({ decision: 'continue', evidence_used: [{ ref: 'e1', claim: 'x' }], batch: [exp('e5', 'odd-only sieve halves work', 'skip even numbers in the sieve')] }, l);
  assert.equal(r.hints.length, 1);
});

test('report claiming done without metrics, or touching protected tests, is not trusted', () => {
  const rep = { experiments: [{ id: 'e4', status: 'done', metrics: [], artifacts: [] }] };
  const r = reviewReport(rep, ['e4'], { protectedTouched: ['test_primes.py'] });
  assert.equal(r.ok, false); assert.equal(r.issues.length, 2);
});

test('artifact existence uses the structured path field', () => {
  const rep = { experiments: [{ id: 'e4', status: 'done', metrics: [{ name: 's', value: 1, unit: 's' }], artifacts: [{ path: 'out/raw.json', description: 'all 15 raw timings' }] }] };
  assert.equal(reviewReport(rep, ['e4'], { exists: (p) => p === 'out/raw.json' }).ok, true);
  assert.equal(reviewReport(rep, ['e4'], { exists: () => false }).ok, false);
});

test('a refuted hypothesis with measurements counts as progress', () => {
  const a = assessRound({verifyAfter:{...pass,passed:false}, reportReview:{ok:true}, verified:[{id:'verify1',candidate:'fixture',novel:true,stale:false,informative:true}]});
  assert.equal(a.productive, true); assert.equal(a.objectiveImproved, false);
});

test('A claiming completion does not complete the goal; Hub verification does', () => {
  assert.equal(decide({ goal, ledger, plan: { decision: 'complete' }, verify: { passed: false, summary: '0.3s > 0.15s' }, budget }).state, 'CONTINUE');
  assert.equal(decide({ goal, ledger, plan: { decision: 'continue' }, verify: pass, budget }).state, 'COMPLETION_REVIEW');
  assert.equal(decide({ goal, ledger, plan: { decision: 'continue' }, verify: pass, budget, completionReview: accepted }).state, 'COMPLETED');
});

test('budget exhaustion is EXHAUSTED, never COMPLETED', () => {
  assert.equal(decide({ goal, ledger, plan: { decision: 'continue' }, verify: { passed: false }, budget: { roundsUsed: 6, maxRounds: 6 } }).state, 'EXHAUSTED');
  assert.equal(decide({ goal, ledger, plan: { decision: 'continue' }, verify: { passed: false }, budget: { roundsUsed: 1, maxRounds: 6, quotaExhausted: true } }).state, 'EXHAUSTED');
});

test('stagnation: strategy review first, then STAGNATED', () => {
  const l1 = { ...ledger, rounds: [{ productive: false }, { productive: false }] };
  assert.equal(decide({ goal, ledger: l1, plan: { decision: 'continue' }, planReview: { accept: true }, verify: { passed: false }, budget }).state, 'STRATEGY_REVIEW');
  const l2 = { ...ledger, rounds: [{ productive: false, strategyReview: true }, { productive: false }, { productive: false }] };
  assert.equal(decide({ goal, ledger: l2, plan: { decision: 'continue' }, planReview: { accept: true }, verify: { passed: false }, budget }).state, 'STAGNATED');
});

test('rejected plan gets one revision, a second rejection stagnates', () => {
  const pr = { accept: false, issues: ['e2: near-duplicate'] };
  assert.equal(decide({ goal, ledger, plan: { decision: 'continue' }, planReview: pr, verify: { passed: false }, budget }).state, 'REVISE_PLAN');
  assert.equal(decide({ goal, ledger: { ...ledger, rejectedPlans: 1 }, plan: { decision: 'continue' }, planReview: pr, verify: { passed: false }, budget }).state, 'STAGNATED');
});

test('blocker and approval are distinct from failure', () => {
  assert.equal(decide({ goal, ledger, verify: { passed: false }, budget: { ...budget, blocker: 'kaggle quota' } }).state, 'BLOCKED');
  assert.equal(decide({ goal, ledger, verify: { passed: false }, budget: { ...budget, needsApproval: 'submit to competition' } }).state, 'AWAITING_APPROVAL');
  assert.equal(decide({ goal: { ...goal, cancelRequested: true }, ledger, verify: { passed: true }, budget }).state, 'CANCELLED');
});

test('passing check with a rejected intent review is not COMPLETED (live case: import-time precomputation)', () => {
  const rej = { ...accepted, intent_met:false, verdict: 'reject', concerns: ['0s measures a lookup after import-time precomputation'] };
  const d1 = decide({ goal, ledger, verify: pass, budget, completionReview: rej });
  assert.equal(d1.state, 'CONTINUE'); assert.deepEqual(d1.feedback, rej.concerns);
  assert.equal(decide({ goal, ledger: { ...ledger, rejectedCompletions: 1 }, verify: pass, budget, completionReview: rej }).state, 'STAGNATED');
  const cav = decide({ goal, ledger, verify: pass, budget, completionReview: { ...accepted, verdict: 'accept_with_caveats', concerns: ['O(n) memory'] } });
  assert.equal(cav.state, 'COMPLETED'); assert.deepEqual(cav.caveats, ['O(n) memory']);
  assert.equal(decide({ goal: { ...goal, completionReview: false }, ledger, verify: pass, budget }).state, 'COMPLETED');
});
