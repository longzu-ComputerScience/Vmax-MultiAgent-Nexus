import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { recentTurns, nativeSettings } from '../dist/codex-server.js';
import { Store } from '../dist/store.js';
import { tick } from '../dist/daemon.js';
import { reverify } from '../dist/runner.js';
import { adopt, compatible, selection } from '../dist/panel.js';
import { parseReport } from '../dist/workflow.js';
import { run } from '../dist/runner.js';
import { accept } from '../dist/workspace.js';
import { fixture, claim, check, direct, drive, research } from './fixture.mjs';

test('v2 projects, runs, idempotency, events, approvals and backup survive migration', async () => {
  const { home, s, submit } = fixture();
  const brief = { ...direct, policy: { approval: true } };
  const id = submit(brief, 'v2');
  await drive(s, () => claim());
  const db = s.db;
  db.exec(
    'DROP TABLE bindings; DROP TABLE native_sessions; DROP INDEX one_delivery; ALTER TABLE runs DROP COLUMN delivery; ALTER TABLE runs DROP COLUMN surface; PRAGMA user_version=2',
  );
  const upgraded = new Store(home),
    backup = upgraded.meta('migrationBackup');
  assert.match(backup, /hub-0.2-/);
  const old = new DatabaseSync(backup, { readOnly: true });
  assert.equal(old.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.equal(old.prepare('PRAGMA user_version').get().user_version, 2);
  for (const table of ['goals', 'projects', 'events', 'approvals', 'runs']) {
    const query = 'select * from ' + table;
    const rows = old.prepare(query).all();
    assert.ok(rows.length > 0);
    const fresh = upgraded.db.prepare(query).all();
    assert.equal(rows.length, fresh.length);
    for (const [index, row] of rows.entries())
      for (const k of Object.keys(row)) assert.deepEqual(row[k], fresh[index][k]);
  }
  assert.equal(upgraded.submit('scratch', 'v2', brief).id, id);
  assert.equal(new Store(home).meta('migrationBackup'), backup);
  old.close();
});
test('panel text needs a final marker, evidence survives long answers', () => {
  const report = 'a'.repeat(6200);
  assert.deepEqual(parseReport(report + '\nVMAX: done', 'review'), { status: 'done', report });
  for (const text of ['no marker', '', 'text\nVMAX: done\nextra'])
    assert.equal(parseReport(text, 'review').status, 'needs_user');
});
test('an open Codex window gets the task through its queue only from 0.180, older ones are waited for', async () => {
  const { queueRuns } = await import('../dist/panel.js');
  assert.equal(queueRuns('codex-cli 0.179.0-alpha.5.1'), false);
  assert.equal(queueRuns('codex-cli 0.180.0-alpha.5.1'), true);
  assert.equal(queueRuns('codex-cli 1.2.0'), true);
  for (const unknown of [undefined, '', 'codex']) assert.equal(queueRuns(unknown), false);
});
test('a Codex turn running in an open window is not mistaken for a stopped one', async () => {
  const { turnOver } = await import('../dist/panel.js');
  const holder = (state) => async () => state;
  const running = { status: 'interrupted', completedAt: null };
  assert.equal(await turnOver(running, true, holder('open')), false);
  assert.equal(await turnOver(running, true, holder('busy')), false);
  assert.equal(await turnOver(running, true, holder('closed')), true);
  assert.equal(await turnOver(running, false, holder('open')), true);
  assert.equal(await turnOver({ status: 'inProgress', completedAt: null }, true, holder('closed')), false);
  assert.equal(await turnOver({ status: 'interrupted', completedAt: 5 }, true, holder('open')), true);
});
test('Codex Full access, writes during research, unknown permissions, effort and model mismatch fail before enqueue', () => {
  const step = { model: 'gpt-6.2-sol', effort: 'medium', role: 'research' };
  const row = {
    approval: 'on-request',
    model: step.model,
    effort: step.effort,
    policy: { type: 'managed', network: 'restricted', file_system: { type: 'restricted', entries: [] } },
  };
  assert.equal(compatible(row, step), undefined);
  for (const patch of [
    { approval: 'never' },
    { policy: { type: 'dangerFullAccess' } },
    { policy: { ...row.policy, network: 'enabled' } },
    { model: 'outside' },
    { effort: 'high' },
    {
      policy: {
        ...row.policy,
        file_system: {
          type: 'restricted',
          entries: [{ access: 'write', path: { type: 'special', value: { kind: 'project_roots' } } }],
        },
      },
    },
  ])
    assert.ok(compatible({ ...row, ...patch }, step));
  // Without an explicit choice in the brief the open session keeps its own model and effort.
  const loose = { ...step, keep: { model: true, effort: true } };
  const other = { ...row, model: 'gpt-6-luna', effort: 'high' };
  assert.equal(compatible(other, loose), undefined);
  assert.deepEqual([adopt(loose, other).model, adopt(loose, other).effort], ['gpt-6-luna', 'high']);
  assert.equal(adopt(step, other).model, step.model);
  assert.ok(compatible({ ...other, approval: 'never' }, loose));
  // A model outside the subscription list is refused even when the session keeps its own choice.
  assert.match(compatible({ ...other, model: 'gpt-6.2-astra' }, loose), /sends only to/);
  assert.equal(compatible({ ...other, model: 'gpt-6.3-astra' }, loose), undefined);
});
function granted() {
  const f = fixture();
  f.s.access('scratch', { checkout: true, panel: true });
  return f;
}
test('direct uses ignored resources and a private index, requested approval pins the verified changes', async () => {
  const { s, repo, git, home, submit } = granted();
  writeFileSync(join(repo, '.gitignore'), 'cache/\n');
  git('add', 'example.txt', '.gitignore');
  git('commit', '-qm', 'baseline');
  mkdirSync(join(repo, 'cache'));
  writeFileSync(join(repo, 'cache', 'word'), 'local');
  const base = git('rev-parse', 'HEAD'),
    idx = git('ls-files', '--stage');
  const id = submit({
    ...direct,
    files: ['answer.txt', 'double.js'],
    surface: 'headless',
    policy: { approval: true },
  });
  await drive(s, (_role, _prompt, _signal, r) => {
    assert.equal(r.tree, repo);
    assert.equal(readFileSync(join(r.tree, 'cache', 'word'), 'utf8'), 'local');
    return claim();
  });
  assert.equal(s.goal(id).state, 'AWAITING_APPROVAL');
  assert.equal(s.goal(id).p.place, 'checkout');
  assert.equal(existsSync(join(home, 'worktrees')), false);
  s.resolve(s.db.prepare('SELECT id FROM approvals WHERE goal=?').get(id).id, true, 'fixture');
  await drive(s, () => assert.fail());
  const g = s.goal(id);
  assert.equal(g.state, 'COMPLETED');
  assert.equal(git('ls-files', '--stage'), idx);
  assert.equal(git('rev-parse', 'HEAD'), base);
  assert.equal(git('show', g.p.commit + ':answer.txt'), 'verified');
  assert.equal((await reverify(s, g, check)).verification.passed, true);
  // Second goal turn in the same checkout before and after the user accepts.
  s.control(id, 'amend', 'also double');
  await drive(s, (_role, _prompt, _signal, r) => {
    assert.equal(r.tree, repo);
    assert.equal(r.mode, 'resume');
    writeFileSync(join(repo, 'double.js'), 'x => 2 * x');
    return { status: 'done', report: 'ok' };
  });
  s.resolve(s.db.prepare("SELECT id FROM approvals WHERE state='PENDING'").get().id, true, '');
  await drive(s, () => assert.fail());
  const next = s.goal(id);
  assert.equal(next.state, 'COMPLETED', next.reason);
  assert.equal(git('diff', '--name-only', base, next.p.commit), 'answer.txt\ndouble.js');
  assert.equal(accept(home, next.p.key, repo, next.p.commit, next.p.checkout).changed, true);
  assert.equal(git('status', '--porcelain'), '');
  s.control(id, 'amend', 'third');
  await drive(s, (_role, _prompt, _signal, r) => {
    assert.deepEqual([r.tree, r.mode], [repo, 'resume']);
    writeFileSync(join(repo, 'double.js'), 'x => x + x');
    return { status: 'done', report: 'ok' };
  });
  assert.equal(s.goal(id).state, 'AWAITING_APPROVAL', s.goal(id).reason);
});
test('staged, unstaged, untracked stay intact. Research uses checkout, write isolates', async () => {
  const { s, git, repo, submit } = granted();
  git('add', 'example.txt');
  writeFileSync(join(repo, 'example.txt'), 'operator later edits');
  writeFileSync(join(repo, 'more.txt'), 'untracked');
  const snapshot = () => [
    git('ls-files', '--stage'),
    git('diff'),
    git('status', '--porcelain'),
    readFileSync(join(repo, 'more.txt'), 'utf8'),
  ];
  const before = snapshot(),
    q = submit({ ...research, surface: 'headless' });
  await drive(s, () => ({ status: 'done', report: 'example.txt:1' }));
  assert.equal(s.goal(q).p.place, 'checkout');
  assert.equal(s.goal(q).state, 'COMPLETED');
  const id = submit({ ...direct, surface: 'headless' });
  await drive(s, () => claim());
  assert.equal(s.goal(id).p.place, 'worktree');
  assert.equal(s.goal(id).state, 'COMPLETED');
  const forced = submit({ ...direct, place: 'checkout' });
  await drive(s, () => assert.fail());
  assert.equal(s.goal(forced).state, 'BLOCKED');
  assert.deepEqual(snapshot(), before);
});
test('checkout and panel require separate grants. Explicit panel waits on the matching workspace', async () => {
  const denied = fixture();
  for (const choice of [{ place: 'checkout' }, { surface: 'panel' }])
    assert.throws(() => denied.submit({ ...direct, ...choice }), /permission/);
  const { s, submit, repo } = granted(),
    id = submit({ ...research, surface: 'panel' }),
    g = s.goal(id),
    sid = randomUUID();
  s.db
    .prepare('INSERT INTO bindings VALUES(?,?,?,?,?,?,NULL)')
    .run('scratch', 'codex', sid, repo, 'checkout', Date.now());
  const step = g.p.rights.plan[0];
  assert.equal(selection(s, g, step, repo), sid);
  assert.equal(selection(s, g, step, join(repo, 'other')), '');
  assert.equal(selection(s, g, { ...step, role: 'review' }, repo), undefined);
});
test('recovery adopts exactly the original delivery. Stop stays STOPPING until the native turn really ended', async () => {
  const { s, submit } = fixture(),
    id = submit(research),
    g = s.goal(id);
  g.p.delivery = { attempt: 'a', key: randomUUID(), session: randomUUID(), provider: 'codex' };
  g.p.calls = 1;
  g.effect = 'inference';
  g.owner = 'dead';
  g.heartbeat = 0;
  s.db.prepare("INSERT INTO runs(id,goal,state) VALUES('a',?,'RUNNING')").run(id);
  s.save(g);
  tick(s, () => {});
  const live = s.goal(id);
  assert.equal(live.p.calls, 1);
  assert.deepEqual(live.p.delivery, g.p.delivery);
  assert.equal(s.db.prepare('SELECT state FROM runs').get().state, 'RUNNING');
  live.owner = null;
  s.save(live);
  assert.equal(s.control(id, 'pause').state, 'STOPPING');
  assert.throws(() => s.control(id, 'resume'), /invalid state/);
  assert.throws(() => s.control(id, 'amend', 'retry'), /still running/);
  const settleWith = async (result) => {
    const jobs = [];
    tick(s, (goal, owner) => jobs.push(run(s, goal, owner, undefined, undefined, async () => result)), Date.now() + 61000);
    await Promise.all(jobs);
    return s.goal(id);
  };
  const still = await settleWith({ ended: false, reason: 'Press Stop in the Codex panel' });
  assert.equal(still.state, 'STOPPING');
  assert.match(still.reason, /Press Stop/);
  assert.equal(still.owner, null);
  assert.equal(s.control(id, 'cancel').state, 'STOPPING');
  const over = await settleWith({ ended: true, reason: 'ok', usage: { input_tokens: 5, cached_input_tokens: 0, output_tokens: 1 } });
  assert.equal(over.state, 'CANCELLED');
  assert.equal(over.p.delivery, undefined);
  const row = s.db.prepare('SELECT state,usage FROM runs').get();
  assert.deepEqual([row.state, JSON.parse(row.usage).input_tokens], ['INTERRUPTED', 5]);
});
test('bounded Codex observation checks workspace, order and read-only compatibility fallback', async () => {
  const id = randomUUID(),
    cwd = process.cwd(),
    methods = [];
  const turns = Array.from({ length: 2000 }, (_, id) => ({ id, itemsView: 'full', items: [] }));
  let unsupported = false;
  const rpc = {
    async call(method, options) {
      methods.push(method);
      if (method === 'thread/read')
        return {
          thread: {
            id,
            cwd,
            source: 'vscode',
            modelProvider: 'openai',
            turns: options.includeTurns ? turns : [],
          },
        };
      if (unsupported) throw Error('unsupported');
      return { data: turns.slice(-options.limit).reverse() };
    },
  };
  assert.deepEqual((await recentTurns(rpc, id, cwd)).turns, turns.slice(-5));
  unsupported = true;
  assert.equal((await recentTurns(rpc, id, cwd)).turns.length, 2000);
  await assert.rejects(recentTurns(rpc, id, cwd + '-other'), /mismatch/);
  assert.deepEqual([...new Set(methods)], ['thread/read', 'thread/turns/list']);
});
test('a delivery cancelled before it started returns its call to the budget', async () => {
  const { s, submit } = fixture(),
    id = submit(research),
    g = s.goal(id);
  g.p.delivery = { attempt: 'b', key: randomUUID(), session: randomUUID(), provider: 'codex', owner: true };
  g.p.calls = 1;
  g.effect = 'inference';
  s.db.prepare("INSERT INTO runs(id,goal,state) VALUES('b',?,'RUNNING')").run(id);
  s.save(g);
  assert.equal(s.control(id, 'cancel').state, 'STOPPING');
  const jobs = [];
  tick(s, (goal, owner) => jobs.push(run(s, goal, owner, undefined, undefined, async () => ({ ended: true, reason: 'removed before it started', unstarted: true }))), Date.now() + 61000);
  await Promise.all(jobs);
  const over = s.goal(id);
  assert.equal(over.state, 'CANCELLED');
  assert.equal(over.p.calls, 0);
  assert.equal(s.db.prepare("SELECT state FROM runs WHERE id='b'").get().state, 'REFUSED');
});
test('a resumed Codex session gets its own approval, permissions, model and effort back', () => {
  const t = { approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: { type: 'readOnly' }, model: 'gpt-6.2-sol', reasoningEffort: 'high', serviceTier: null };
  assert.deepEqual(nativeSettings('t1', { ...t, activePermissionProfile: { id: ':workspace', extends: null } }), {
    threadId: 't1', approvalPolicy: 'on-request', approvalsReviewer: 'user', permissions: ':workspace', model: 'gpt-6.2-sol', effort: 'high', serviceTier: null,
  });
  const legacy = nativeSettings('t1', { ...t, activePermissionProfile: null });
  assert.deepEqual(legacy.sandboxPolicy, { type: 'readOnly' });
  assert.equal('permissions' in legacy, false);
});
