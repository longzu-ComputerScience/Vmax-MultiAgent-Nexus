// Offline tests for the Claude billing gate decision. Run: node --test poc/thin/claude-gate.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decide } from './claude.mjs';
const init = { apiKeySource: 'none' };
const report = (credits, session = 20, weekly = 3) => ({ rate_limits: { limits: [{ kind: 'session', group: 'session', percent: session, resets_at: '2026-12-16T00:00:00Z' }, { kind: 'weekly_all', group: 'weekly', percent: weekly, resets_at: '2026-12-22T00:00:00Z' }], extra_usage: credits } });
const off = { is_enabled: false };
test('subscription login with credits off is ready', () => assert.equal(decide(init, report(off), 70).state, 'READY'));
test('credits on, missing or unknown always block', () => {
  for (const credits of [{ is_enabled: true }, {}, null, undefined, { is_enabled: 'false' }]) assert.equal(decide(init, report(credits), 70).state, 'BLOCKED');
});
test('any key source other than the subscription login blocks', () => {
  for (const apiKeySource of ['ANTHROPIC_API_KEY', 'apiKeyHelper', 'user', undefined]) assert.equal(decide({ apiKeySource }, report(off), 70).state, 'BLOCKED');
  assert.equal(decide(undefined, report(off), 70).state, 'BLOCKED');
});
test('missing report, limits or window blocks', () => {
  assert.equal(decide(init, undefined, 70).state, 'BLOCKED');
  assert.equal(decide(init, { rate_limits: null }, 70).state, 'BLOCKED');
  assert.equal(decide(init, { rate_limits: { limits: [], extra_usage: off } }, 70).state, 'BLOCKED');
  const r = report(off); r.rate_limits.limits.pop();
  assert.equal(decide(init, r, 70).state, 'BLOCKED');
});
test('threshold waits for the latest reset of the windows that are full', () => {
  const d = decide(init, report(off, 70, 80), 70);
  assert.equal(d.state, 'WAITING_QUOTA');
  assert.equal(d.reset, '2026-12-22T00:00:00Z');
});
