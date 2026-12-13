import test from 'node:test';
import assert from 'node:assert/strict';
import { assessRound, decide, reviewPlan } from '../dist/gate.js';
import { quota, cleanEnv, claude, codexArgs } from '../dist/adapters.js';
import { verify } from '../dist/verify.js';
import { review } from './fixture.mjs';

const score = (value, direction = 'maximize', target = 0.7) => ({
  id: 'v1',
  candidate: 'rev' + value,
  passed: true,
  summary: 'accuracy',
  measurements: [{ name: 'm', value, target, direction }],
});
const assess = (verifyBefore, verifyAfter, extra = {}) =>
  assessRound({ verifyBefore, verifyAfter, reportReview: { ok: true }, ...extra });
test('maximize, minimize, boolean and conflicting constraints', () => {
  assert.ok(assess(score(0.6), score(0.7)).objectiveImproved);
  assert.ok(assess(score(1, 'minimize'), score(0.6, 'minimize')).objectiveImproved);
  assert.ok(assess(score(false, 'boolean', true), score(true, 'boolean', true)).objectiveImproved);
  const before = score(0.6),
    after = score(0.7);
  before.measurements.push(...score(1, 'minimize').measurements);
  after.measurements.push(...score(2, 'minimize').measurements);
  assert.equal(assess(before, after).productive, false);
});
test('self reports, stale, noninformative, duplicate, mismatched verification are not progress', () => {
  const v = { id: 'v1', candidate: 'rev0.6', novel: true, informative: true, stale: false };
  for (const delta of [
    { id: 'other' },
    { stale: true },
    { novel: false },
    { informative: false },
    { candidate: 'stale' },
  ])
    assert.equal(
      assess(score(0.6), score(0.6), {
        verified: [{ ...v, ...delta }],
        report: { experiments: [{ status: 'done', metrics: [1] }] },
      }).productive,
      false,
    );
  assert.equal(assess(score(0.6), score(0.7), { reportReview: { ok: false } }).productive, false);
});
test('invalid intent, review and verification cannot complete', () => {
  const input = { goal: {}, ledger: {}, verify: score(0.7), budget: { roundsUsed: 1, maxRounds: 3 } };
  const ok = review('v1');
  for (const change of [
    { intent_met: false },
    { intent_met: undefined },
    { evidence: [] },
    { evidence: [' '] },
    { verificationId: 'old' },
    { verdict: 'invented' },
    { verdict: 'accept_with_caveats' },
    { concerns: ['failure'] },
  ])
    assert.equal(decide({ ...input, completionReview: { ...ok, ...change } }).state, 'BLOCKED');
  for (const change of [
    { verify: score(0.2) },
    { reportReview: { ok: false } },
    { verify: { passed: true } },
    { budget: { roundsUsed: 3, maxRounds: 3 } },
  ])
    assert.notEqual(decide({ ...input, ...change, completionReview: ok }).state, 'COMPLETED');
});
test('missing evidence, intra-batch and past duplicates block even mixed batches, justified replication allowed', () => {
  const e = {
    id: 'old',
    hypothesis: 'first unique hypothesis',
    change: 'original',
    metric: 'm',
    decision_rule: 'rule',
    info_value: 'value',
  };
  const fresh = { ...e, id: 'new', hypothesis: 'different method', change: 'vectorization' };
  const ledger = { experiments: [e] };
  const p = { decision: 'continue', batch: [fresh], evidence_used: [{ ref: e.id, claim: 'measured' }] };
  assert.equal(reviewPlan({ ...p, evidence_used: [] }, ledger).accept, false);
  assert.equal(reviewPlan({ ...p, batch: [fresh, { ...fresh, id: 'another' }] }, ledger).accept, false);
  assert.equal(reviewPlan({ ...p, batch: [fresh, { ...e, id: 'again' }] }, ledger).accept, false);
  assert.ok(
    reviewPlan(
      { ...p, batch: [{ ...e, id: 'again', repeatOf: 'old', reason: 'reproduce with new seed' }] },
      ledger,
    ).accept,
  );
});
test('billing: missing auth, extra credits, unknown windows, overage, provider overrides', () => {
  const a = { account: { type: 'chatgpt', planType: 'team' } };
  const window = { usedPercent: 2, windowDurationMins: 300, resetsAt: (Date.now() / 1000) | 0 };
  const r = {
    planType: 'team',
    primary: window,
    secondary: { ...window, windowDurationMins: 10080 },
    rateLimitReachedType: null,
    spendControlReached: false,
    credits: { hasCredits: false, unlimited: false, balance: null },
  };
  const check = (change, account = a) =>
    quota(account, { ordinaryUsageAllowed: true, rateLimits: { ...r, ...change } }, 80).state;
  assert.equal(check({}), 'READY');
  assert.equal(check({ credits: { ...r.credits, balance: '0' } }), 'READY');
  assert.equal(check({ credits: { ...r.credits, balance: '1' } }), 'BLOCKED');
  assert.equal(check({}, { account: { type: 'apiKey' } }), 'BLOCKED');
  for (const change of [
    { credits: null },
    { credits: { ...r.credits, hasCredits: true } },
    { secondary: undefined },
    { planType: 'unknown' },
  ])
    assert.equal(check(change), 'BLOCKED');
  assert.equal(check({ primary: { ...window, usedPercent: 80 } }), 'WAITING_QUOTA');
  process.env.ANTHROPIC_API_KEY = 'dummy';
  process.env.OPENAI_BASE_URL = 'dummy';
  process.env.VMAX_CODEX_PATH = 'dummy';
  for (const key of ['ANTHROPIC_API_KEY', 'OPENAI_BASE_URL', 'VMAX_CODEX_PATH', 'NODE_OPTIONS'])
    assert.equal(cleanEnv()[key], undefined);
  assert.throws(() => claude.parse('{"type":"system","subtype":"init","apiKeySource":"api"}'));
  assert.throws(() => claude.parse('{"type":"rate_limit_event","rate_limit_info":{"overageEnabled":true}}'));
  assert.equal(claude.preflight().state, 'BLOCKED');
  assert.ok(codexArgs('schema').includes('--ignore-user-config'));
});
test('isolated JS check measures cold setup and correctness, blocks host access, loops and warm-only tricks', async () => {
  const check = {
    kind: 'function',
    path: 'fn',
    accuracy: 1,
    cases: [
      { input: 3, expected: 6 },
      { input: 4, expected: 8 },
    ],
    maxColdMs: 100,
    maxWarmMs: 100,
  };
  const evalFn = (source) => verify({ fn: source }, [check], 's');
  assert.ok((await evalFn('x=>x*2')).passed);
  for (const source of [
    'x=>6',
    'x=>process.exit(0)',
    'x=>require("fs")',
    'x=>{while(true){}}',
    '(()=>{let t=Date.now();while(Date.now()-t<130){};return x=>x*2})()',
  ])
    assert.equal((await evalFn(source)).passed, false);
});
