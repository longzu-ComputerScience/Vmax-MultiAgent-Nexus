import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, symlinkSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, direct, claim, drive, review, fake } from './fixture.mjs';
import { tick } from '../dist/daemon.js';
import { reverify } from '../dist/runner.js';
import { checkedPath, safePath, publicUrl, hash } from '../dist/policy.js';
import { treePath } from '../dist/workspace.js';

const trials = (s) => s.db.prepare('select * from runs order by started').all();
const roles = (s) => trials(s).map((r) => r.role);
const plan = (id = 'one', extra = {}) => ({
  decision: 'continue',
  rationale: 'test candidate',
  uncertainty: 'outcome',
  b_autonomy: 'edit authorized files',
  evidence_used: [{ ref: 'answer.txt', claim: 'initial answer', quote: 'baseline' }],
  batch: [
    {
      id,
      hypothesis: 'initial experiment',
      change: 'replace literal',
      metric: '0.answer.txt',
      decision_rule: 'keep when true',
      est_cost: 'low',
      info_value: 'test content',
      repeatOf: '',
      reason: '',
    },
  ],
  verdicts: [],
  ...extra,
});

test('direct workflow commits only to isolated goal branch, with verifiable evidence and duplicate detection', async () => {
  const { s, submit, git, repo } = fixture();
  const before = git('status', '--short'),
    base = git('rev-parse', 'HEAD');
  const id = submit(direct, 'first');
  assert.equal(submit(direct, 'first'), id);
  assert.throws(() => submit({ ...direct, objective: 'changed' }, 'first'), /conflict/);
  await drive(s, () => claim());
  const g = s.goal(id);
  assert.equal(g.state, 'COMPLETED', g.reason);
  assert.deepEqual(roles(s), ['B']);
  assert.equal(git('status', '--short'), before);
  assert.equal(git('rev-parse', 'HEAD'), base);
  assert.equal(readFileSync(join(repo, 'answer.txt'), 'utf8'), 'baseline');
  assert.equal(git('show', g.p.commit + ':answer.txt'), 'verified');
  assert.equal(git('show', g.p.commit + ':example.txt'), 'public reference text');
  const r = trials(s)[0];
  assert.equal(hash(JSON.parse(readFileSync(r.evidence))), r.digest);
  assert.equal((await reverify(s, g)).verification.passed, true);
  writeFileSync(join(treePath(s.home, id + '-v1'), 'answer.txt'), 'changed after completion');
  await assert.rejects(reverify(s, g), /stale/);
});
test('false success receives bounded fixes then stagnates with no commit', async () => {
  const { s, submit } = fixture();
  const id = submit();
  await drive(s, () => claim('wrong'));
  assert.equal(s.goal(id).state, 'STAGNATED');
  assert.equal(s.goal(id).p.commit, undefined);
  assert.deepEqual(roles(s), ['B', 'B']);
});
test('research-only cites snapshot, independent review, never B', async () => {
  const { s, submit } = fixture();
  const id = submit({ objective: 'what is in example?', route: 'research', context: ['example.txt'] });
  await drive(s, (role, input) => {
    assert.ok(!input.includes('dirty operator'));
    return role === 'A'
      ? plan('none', {
          decision: 'complete',
          b_autonomy: '',
          batch: [],
          evidence_used: [{ ref: 'example.txt', quote: 'public reference', claim: 'reference' }],
        })
      : review(s.goal(id).p.current.id);
  });
  assert.deepEqual(roles(s), ['A', 'review']);
  assert.equal(s.goal(id).state, 'COMPLETED', s.goal(id).reason);
});
test('research_execute verifies every candidate and publishes passing alternative', async () => {
  const { s, submit } = fixture();
  const id = submit({ ...direct, route: 'research_execute' });
  const a = plan();
  a.batch.push({ ...a.batch[0], id: 'two', hypothesis: 'alternative method', change: 'direct copy' });
  const b = claim('wrong', 'one');
  b.experiments.push(...claim('verified', 'two').experiments);
  await drive(s, (role) => (role === 'A' ? a : role === 'B' ? b : review(s.goal(id).p.current.id)));
  const g = s.goal(id);
  assert.equal(g.state, 'COMPLETED', g.reason);
  assert.deepEqual(roles(s), ['A', 'B', 'review']);
  assert.deepEqual(
    g.p.experiments.map((e) => e.verification.passed),
    [false, true],
  );
});
test('iteration uses actual prior checks, changes strategy once, then stops on stagnation', async () => {
  const { s, submit } = fixture();
  const id = submit({ ...direct, route: 'iterate' });
  const strategies = [];
  await drive(s, (role, input) => {
    const g = s.goal(id),
      prior = g.p.experiments.at(-1);
    if (role === 'B') return claim('still wrong', g.p.plan.batch[0].id);
    strategies.push(input.includes('Strategy review:'));
    const a = plan('e' + g.p.rounds.length);
    if (prior) {
      a.evidence_used.push({ ref: prior.id, quote: prior.verification.summary, claim: 'negative' });
      a.verdicts.push({ experiment_id: prior.id, verdict: 'refuted', reason: 'still failed' });
      a.batch[0].hypothesis = ['', 'another idea', 'third option'][g.p.rounds.length];
      a.batch[0].change = ['', 'alternate approach', 'switch completely'][g.p.rounds.length];
    }
    return a;
  });
  assert.deepEqual(roles(s), ['A', 'B', 'A', 'B', 'A', 'B']);
  assert.deepEqual(strategies, [false, false, true]);
  assert.equal(s.goal(id).state, 'STAGNATED');
});
test('review rejects benchmark gaming twice and prevents branch publication', async () => {
  const { s, submit } = fixture();
  const id = submit({ ...direct, risk: 'performance' });
  await drive(s, (role) => (role === 'B' ? claim() : review(s.goal(id).p.current.id, false)));
  assert.deepEqual(roles(s), ['B', 'review', 'B', 'review']);
  assert.equal(s.goal(id).state, 'STAGNATED');
  assert.ok(s.goal(id).p.rounds.every((r) => !r.productive));
  assert.equal(s.goal(id).p.commit, undefined);
});
test('a required review obeys quota, resume rechecks provider before dispatch', async () => {
  const { s, submit } = fixture();
  const id = submit({ ...direct, risk: 'ml' });
  const pending = async (...args) =>
    args[1] === 'review'
      ? { state: 'WAITING_QUOTA', reason: 'quota', reset: Date.now() + 10000 }
      : fake(() => claim())(...args);
  await drive(s, null, pending);
  assert.equal(s.goal(id).state, 'WAITING_QUOTA');
  assert.deepEqual(roles(s), ['B']);
  tick(s, () => assert.fail('no work expected'));
  s.control(id, 'resume');
  await drive(s, null, async () => ({ state: 'BLOCKED', reason: 'authentication' }));
  assert.equal(s.goal(id).state, 'BLOCKED');
  assert.deepEqual(roles(s), ['B']);
});
test('reserve mandatory review budget, Claude-only policy blocks before spawn', async () => {
  const { s, submit } = fixture();
  const one = submit({ ...direct, risk: 'complex', policy: { maxCalls: 1 } });
  const two = submit({ ...direct, policy: { providers: ['claude'] } });
  await drive(s, () => claim());
  assert.equal(s.goal(one).state, 'EXHAUSTED');
  assert.equal(s.goal(two).state, 'BLOCKED');
  assert.deepEqual(roles(s), []);
});
test('10 virtual minutes waiting for external checkpoint create zero runs, terminal status cannot reverse', async () => {
  const { s, submit } = fixture();
  const id = submit({ ...direct, job: { id: 'train1', timeoutSeconds: 900 } });
  const now = Date.now();
  for (let t = 0; t <= 600; t++) tick(s, () => assert.fail('waiting must not start runners'), now + t * 1000);
  assert.equal(s.goal(id).state, 'WAITING_EXTERNAL');
  assert.deepEqual(roles(s), []);
  s.checkpoint(id, 1, 'train1', 'COMPLETE', 'accuracy ready');
  assert.throws(() => s.checkpoint(id, 1, 'train1', 'RUNNING', 'restart'));
  await drive(s, (_, input) => {
    assert.match(input, /accuracy ready/);
    return claim();
  });
  assert.equal(s.goal(id).state, 'COMPLETED');
});
test('approval binds to local commit and revision, single consumption', async () => {
  const { s, submit } = fixture();
  const id = submit({ ...direct, policy: { approval: true } });
  await drive(s, () => claim());
  assert.equal(s.goal(id).state, 'AWAITING_APPROVAL');
  const approval = s.db.prepare('SELECT id FROM approvals').get().id;
  s.resolve(approval, true, 'approved locally');
  assert.throws(() => s.resolve(approval, true, ''));
  await drive(s, () => assert.fail('no new run'));
  assert.equal(s.goal(id).state, 'COMPLETED');
});
test('amend invalidates pending approval and sessions, pause/resume uses new brief', async () => {
  const { s, submit } = fixture();
  const id = submit({ ...direct, policy: { approval: true } });
  await drive(s, () => claim());
  const approval = s.db.prepare('SELECT id FROM approvals').get().id;
  s.control(id, 'amend', '', { ...direct, objective: 'new objective' });
  assert.throws(() => s.resolve(approval, true, ''));
  s.control(id, 'pause');
  tick(s, () => assert.fail('paused'));
  s.control(id, 'resume');
  await drive(s, (_, input) => {
    assert.match(input, /new objective/);
    assert.doesNotMatch(input, /Replace answer/);
    return claim();
  });
  assert.equal(s.goal(id).rev, 2);
  assert.equal(s.goal(id).state, 'COMPLETED');
  assert.equal(new Set(trials(s).map((r) => r.session)).size, 2);
});
test('malicious file output, command injection, traversal, protected files, links and SSRF blocked', async () => {
  const { s, submit, root } = fixture();
  for (const f of [
    '.git/config',
    '../secret',
    'X:/x',
    'sub\\x',
    'answer.txt:stream',
    'auth.json',
    'a/ .',
    'CON.txt',
    'aux',
    'bad;echo',
  ])
    assert.throws(() => safePath(f));
  for (const url of [
    'https://localhost/',
    'file:///C:/',
    'https://nodejs.org@127.0.0.1/',
    'https://nodejs.org/x?data=abc',
  ])
    assert.throws(() => publicUrl(url));
  assert.throws(() => submit({ ...direct, command: 'echo injected' }));
  assert.throws(() => submit({ ...direct, policy: { protected: ['answer.txt'] } }));
  assert.throws(() => submit({ ...direct, policy: { providers: ['unknown'] } }));
  const folder = join(root, 'inside');
  mkdirSync(folder);
  symlinkSync(s.home, join(folder, 'escape'), 'junction');
  assert.throws(() => checkedPath(folder, 'escape/hub.db.txt'));
  for (const path of ['../policy.json', 'example.txt', 'registry.json', '../hub.db', 'tests/suite.js']) {
    const id = submit();
    await drive(s, () => claim('bad', 'direct', path));
    assert.equal(s.goal(id).state, 'BLOCKED');
    assert.equal(s.goal(id).p.rounds.length, 0);
    assert.equal(readFileSync(join(treePath(s.home, id + '-v1'), 'answer.txt'), 'utf8'), 'baseline');
  }
  assert.equal(existsSync(join(s.home, 'policy.json')), false);
});
test('changed global policy invalidates work before review', async () => {
  const { s, submit } = fixture();
  const id = submit({ ...direct, risk: 'complex' });
  await drive(s, () => {
    writeFileSync(join(s.home, 'policy.json'), '{"maxCalls":1}');
    return claim();
  });
  assert.equal(s.goal(id).state, 'BLOCKED');
  assert.deepEqual(roles(s), ['B']);
});

test('tampered evidence invalidates pending publication after approval', async () => {
  const { s, submit } = fixture();
  const id = submit({ ...direct, policy: { approval: true } });
  await drive(s, () => claim());
  writeFileSync(trials(s)[0].evidence, '{}');
  s.resolve(s.db.prepare('SELECT id FROM approvals').get().id, true, '');
  await drive(s, () => assert.fail('no automatic retry'));
  assert.equal(s.goal(id).state, 'BLOCKED');
  assert.match(s.goal(id).reason, /corrupted evidence/);
});
test('unapproved action request cannot escape the schema, even with a passing candidate', async () => {
  const { s, submit } = fixture();
  const id = submit();
  await drive(s, () => ({ ...claim(), action_requests: [{ name: 'kaggle.competition.submit' }] }));
  assert.equal(s.goal(id).state, 'BLOCKED');
  assert.match(s.goal(id).reason, /unsupported agent action/);
  assert.equal(s.goal(id).p.commit, undefined);
});
test('stale working tree is blocked before resume; changed revision gets clean context', async () => {
  const { s, submit } = fixture();
  const id = submit();
  await drive(s, null, async () => ({ state: 'WAITING_QUOTA', reason: 'limit', reset: Date.now() + 10000 }));
  writeFileSync(join(treePath(s.home, id + '-v1'), 'answer.txt'), 'outside edit');
  s.control(id, 'resume');
  await drive(s, () => assert.fail('stale input'));
  assert.equal(s.goal(id).state, 'BLOCKED');
  assert.equal(trials(s).length, 0);
  assert.match(s.goal(id).reason, /stale worktree/);
});
test('approval denial cancels; outdated decision cannot release another goal', async () => {
  const { s, submit } = fixture();
  const id = submit({ ...direct, policy: { approval: true } });
  await drive(s, () => claim());
  const approval = s.db.prepare('SELECT id FROM approvals').get().id;
  s.resolve(approval, false, 'declined');
  assert.equal(s.goal(id).state, 'CANCELLED');
  assert.throws(() => s.resolve(approval, true, ''));
});
test('research proposal with unknown source is revised once then stagnates', async () => {
  const { s, submit } = fixture();
  const id = submit({ ...direct, route: 'iterate' });
  await drive(s, () =>
    plan('idea', { evidence_used: [{ ref: 'absent', quote: 'fabricated', claim: 'source' }] }),
  );
  assert.deepEqual(roles(s), ['A', 'A']);
  assert.equal(s.goal(id).state, 'STAGNATED');
});
test('failed or expired external job blocks before any inference', () => {
  const { s, submit } = fixture();
  const a = submit({ ...direct, job: { id: 'a', timeoutSeconds: 1 } });
  const b = submit({ ...direct, job: { id: 'b', timeoutSeconds: 15 } });
  s.checkpoint(b, 1, 'b', 'FAILED', 'job failed');
  tick(s, () => assert.fail('unexpected worker'), Date.now() + 2000);
  assert.equal(s.goal(a).state, 'BLOCKED');
  assert.equal(s.goal(b).state, 'BLOCKED');
  assert.deepEqual(roles(s), []);
});
test('empty B discretion grants only the exact plan, mixed metrics need revision', async () => {
  const { s, submit } = fixture();
  const id = submit({ ...direct, route: 'iterate' });
  let calls = 0;
  await drive(s, (role, input) => {
    if (role === 'A') {
      const a = plan('one', { b_autonomy: '' });
      if (!calls++) a.batch[0].metric = '0.answer.txt,unknown';
      return a;
    }
    if (role === 'B') {
      assert.match(input, /Implement the plan exactly/);
      return claim('verified', 'one');
    }
    return review(s.goal(id).p.current.id);
  });
  assert.equal(s.goal(id).state, 'COMPLETED', s.goal(id).reason);
  assert.deepEqual(roles(s), ['A', 'A', 'B', 'review']);
});
