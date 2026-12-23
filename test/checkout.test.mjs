// Direct work in the user's own repository: nothing is isolated, committed or cleaned up unasked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { reverify } from '../dist/runner.js';
import { tick } from '../dist/daemon.js';
import { run } from '../dist/runner.js';
import { detect } from '../dist/detect.js';
import { fixture, claim, check, direct, drive, fake, policy, research } from './fixture.mjs';
import { temp } from './temp.mjs';

const here = { ...direct, place: 'auto', surface: 'headless' };
const free = { ...here, files: [], acceptance: { criteria: 'as asked' } };
function repo(access = {}) {
  const f = fixture(temp('checkout'), { ...policy, write: ['**'] });
  f.git('config', 'user.name', 'Owner');
  f.git('config', 'user.email', 'owner@localhost');
  f.git('config', 'core.hooksPath', 'NUL');
  f.git('config', 'commit.gpgSign', 'false');
  f.git('config', 'core.autocrlf', 'false');
  f.s.access('scratch', { checkout: true, ...access });
  const file = (name) => join(f.repo, name);
  return {
    ...f,
    put: (name, text) => writeFileSync(file(name), text),
    get: (name) => readFileSync(file(name), 'utf8'),
    // Everything Git knows apart from the working files.
    state: () => [f.git('rev-parse', 'HEAD'), f.git('branch', '-a'), f.git('ls-files', '--stage'), f.git('stash', 'list')],
    clean: () => (f.git('add', '-A'), f.git('commit', '-qm', 'clean')),
    ask: (id) => f.s.db.prepare("SELECT id FROM approvals WHERE goal=? AND state='PENDING'").get(id).id,
  };
}
const ok = { status: 'done', report: 'ok' };

test('clean repository: work happens in place, completes without a commit, a branch or a worktree', async () => {
  const f = repo();
  f.clean();
  const before = f.state(),
    id = f.submit(here);
  await drive(f.s, (_role, prompt, _signal, r) => {
    assert.equal(r.tree, f.repo);
    assert.match(prompt, /user's own checkout\. Do not commit/);
    return claim();
  });
  const g = f.s.goal(id);
  assert.equal(g.state, 'COMPLETED', g.reason);
  assert.equal(f.get('answer.txt'), 'verified');
  assert.equal(g.p.commit, undefined);
  assert.deepEqual(f.state(), before);
  assert.equal(existsSync(join(f.home, 'worktrees')), false);
  assert.equal((await reverify(f.s, g, check)).verification.passed, true);
  f.put('answer.txt', 'later');
  await assert.rejects(reverify(f.s, f.s.goal(id), check), /answer\.txt changed after/);
});

test('staged, unstaged and untracked work stays as it was, only the change of the task is reported', async () => {
  const f = repo();
  f.put('staged.txt', 'staged');
  f.git('add', 'staged.txt');
  f.put('staged.txt', 'staged, then edited');
  f.put('double.js', 'user edit');
  f.put('note.txt', 'untracked');
  f.put('mine.txt', 'stays');
  rmSync(join(f.repo, 'example.txt'));
  const before = f.state(),
    id = f.submit(free);
  await drive(f.s, (_role, prompt) => {
    assert.match(prompt, /uncommitted changes of theirs/);
    // Same file as the user's edit: the agent builds on it.
    f.put('double.js', f.get('double.js') + ' + agent');
    f.put('note.txt', 'untracked + agent');
    f.put('new.txt', 'new');
    return ok;
  });
  const g = f.s.goal(id);
  assert.equal(g.state, 'COMPLETED', g.reason);
  assert.deepEqual(g.p.candidate.changes.map((c) => c.path), ['double.js', 'new.txt', 'note.txt']);
  assert.deepEqual(f.state(), before);
  assert.deepEqual([f.get('staged.txt'), f.get('mine.txt'), f.get('double.js')], ['staged, then edited', 'stays', 'user edit + agent']);
  assert.equal(existsSync(join(f.repo, 'example.txt')), false);
  // The user's version from before the task can be looked up.
  assert.equal(readFileSync(join(f.home, 'runs', g.p.key + '-before', 'double.js'), 'utf8'), 'user edit');
});

test('two tasks in a row: same repository, same session, changes add up', async () => {
  const f = repo(),
    id = f.submit({ ...here, files: [] });
  let session;
  await drive(f.s, () => claim());
  session = f.s.goal(id).p.sessions[0].id;
  f.put('between.txt', 'user edit between the tasks');
  f.s.control(id, 'amend', 'Also change double.js');
  await drive(f.s, (_role, _prompt, _signal, r) => {
    assert.deepEqual([r.tree, r.mode, r.parent.id], [f.repo, 'resume', session]);
    f.put('double.js', 'x => 2 * x');
    return ok;
  });
  const g = f.s.goal(id);
  assert.equal(g.state, 'COMPLETED', g.reason);
  assert.deepEqual(g.p.candidate.changes.map((c) => c.path), ['answer.txt', 'double.js']);
  // A new goal starts from the same uncommitted files and does not claim them.
  const next = f.submit(free);
  await drive(f.s, () => (f.put('third.txt', '3'), ok));
  assert.deepEqual(f.s.goal(next).p.candidate.changes.map((c) => c.path), ['third.txt']);
  // The user commits everything. The follow-up does not depend on where HEAD is.
  f.clean();
  f.s.control(id, 'amend', 'again');
  await drive(f.s, (_role, _prompt, _signal, r) => (assert.equal(r.mode, 'resume'), f.put('double.js', 'x => x + x'), ok));
  assert.equal(f.s.goal(id).state, 'COMPLETED', f.s.goal(id).reason);
});

test('a task or a research goal without file changes completes', async () => {
  const f = repo();
  for (const brief of [free, { ...research, surface: 'headless' }]) {
    const id = f.submit(brief);
    await drive(f.s, () => ok);
    assert.equal(f.s.goal(id).state, 'COMPLETED', f.s.goal(id).reason);
  }
});

test('a requested commit holds exactly the files of the task and leaves the index of the user alone', async () => {
  const f = repo();
  f.put('staged.txt', 'staged');
  f.git('add', 'staged.txt');
  f.put('note.txt', 'untracked');
  const base = f.git('rev-parse', 'HEAD'),
    id = f.submit({ ...free, commit: 'Add the answer' });
  await drive(f.s, () => (f.put('new.txt', 'new'), rmSync(join(f.repo, 'double.js')), claim()));
  const g = f.s.goal(id);
  assert.equal(g.state, 'COMPLETED', g.reason);
  assert.equal(g.p.commit, f.git('rev-parse', 'HEAD'));
  assert.equal(f.git('rev-parse', 'HEAD^'), base);
  assert.equal(f.git('log', '-1', '--format=%s %an'), 'Add the answer Owner');
  assert.deepEqual(f.git('show', '--name-status', '--format=', 'HEAD').split('\n').sort(), ['A\tnew.txt', 'D\tdouble.js', 'M\tanswer.txt']);
  assert.equal(f.git('status', '--porcelain'), 'M example.txt\nA  staged.txt\n?? note.txt');
  // Follow-up after a commit: same session, only the new change counts.
  f.s.control(id, 'amend', 'more');
  await drive(f.s, (_role, _prompt, _signal, r) => (assert.equal(r.mode, 'resume'), f.put('new.txt', 'newer'), ok));
  assert.deepEqual(f.s.goal(id).p.candidate.changes.map((c) => c.path), ['new.txt']);
  assert.throws(() => repo({ commit: false }).submit({ ...free, commit: true }), /commit is not allowed/);
});

test('a commit that would include earlier edits of the user asks first, no keeps the work uncommitted', async () => {
  for (const yes of [true, false]) {
    const f = repo();
    f.put('double.js', 'user edit');
    const base = f.git('rev-parse', 'HEAD'),
      id = f.submit({ ...free, commit: true });
    await drive(f.s, () => (f.put('double.js', 'user edit + agent'), ok));
    assert.equal(f.s.goal(id).state, 'AWAITING_APPROVAL');
    assert.match(f.s.goal(id).reason, /double\.js/);
    f.s.resolve(f.ask(id), yes, '');
    await drive(f.s, () => assert.fail());
    assert.equal(f.s.goal(id).state, 'COMPLETED', f.s.goal(id).reason);
    assert.equal(f.git('rev-parse', 'HEAD') === base, !yes);
    assert.equal(f.get('double.js'), 'user edit + agent');
  }
});

test('a commit refused by a hook or by missing identity keeps files and index, and can be retried', async () => {
  const f = repo();
  mkdirSync(join(f.repo, '.hooks'));
  f.put('.hooks/pre-commit', '#!/bin/sh\necho lint failed >&2\nexit 1\n');
  f.git('config', 'core.hooksPath', '.hooks');
  const before = f.state(),
    id = f.submit({ ...free, commit: true });
  await drive(f.s, () => (f.put('new.txt', 'new'), ok));
  assert.equal(f.s.goal(id).state, 'BLOCKED');
  assert.match(f.s.goal(id).reason, /git commit failed: lint failed/);
  assert.deepEqual(f.state(), before);
  f.git('config', 'core.hooksPath', 'NUL');
  f.s.control(id, 'resume');
  await drive(f.s, () => assert.fail());
  assert.equal(f.s.goal(id).state, 'COMPLETED', f.s.goal(id).reason);
  assert.equal(f.git('show', '--name-only', '--format=', 'HEAD'), 'new.txt');
});

test('Claude plans, Codex executes, several rounds share the same repository', async () => {
  const f = repo(),
    trees = new Set();
  let round = 0;
  const id = f.submit({ ...here, files: [], steps: [{ role: 'research', runtime: 'claude' }, { role: 'implement', runtime: 'codex' }] });
  await drive(f.s, (role, _prompt, _signal, r) => {
    trees.add(r.tree);
    if (role === 'implement') return round === 1 ? (f.put('double.js', 'first round'), claim()) : (f.put('double.js', 'second round'), ok);
    if (++round === 2) assert.equal(f.get('double.js'), 'first round');
    return round === 3 ? ok : { status: 'execute_and_return', report: 'PLAN ' + round };
  });
  const g = f.s.goal(id);
  assert.equal(g.state, 'COMPLETED', g.reason);
  assert.deepEqual([...trees], [f.repo]);
  assert.equal(f.get('double.js'), 'second round');
  assert.equal(existsSync(join(f.home, 'worktrees')), false);
  assert.equal(f.s.db.prepare('SELECT count(*) n FROM runs').get().n, 5);
});

test('a second goal waits while another one is editing, an old blocked goal does not hold the repository', async () => {
  const f = repo(),
    first = f.submit(here);
  let inside;
  await drive(f.s, async () => {
    if (inside) return claim();
    inside = f.submit(free);
    await drive(f.s, () => assert.fail());
    assert.equal(f.s.goal(inside).state, 'WAITING_SESSION');
    assert.match(f.s.goal(inside).reason, new RegExp('goal ' + first + ' is working in this repository'));
    return { status: 'blocked', report: 'stuck' };
  });
  assert.equal(f.s.goal(first).state, 'BLOCKED');
  const g = f.s.goal(inside);
  g.due = 0;
  f.s.save(g);
  await drive(f.s, () => (f.put('new.txt', 'x'), ok));
  assert.equal(f.s.goal(inside).state, 'COMPLETED', f.s.goal(inside).reason);
});

test('real conflicts stop with their own reason and change nothing', async () => {
  // The branch was switched under the agent.
  const f = repo(),
    id = f.submit(free);
  await drive(f.s, () => (f.put('new.txt', 'x'), f.git('switch', '-qc', 'other'), ok));
  assert.equal(f.s.goal(id).state, 'BLOCKED');
  assert.match(f.s.goal(id).reason, /branch changed from \S+ to other/);
  assert.equal(f.get('new.txt'), 'x');
  // The file of the task changed while the checks ran, twice.
  const c = repo(),
    two = c.submit(here);
  let n = 0;
  await drive(c.s, () => claim(), undefined, async (...a) => {
    const v = await check(...a);
    c.put('answer.txt', 'user ' + ++n);
    return v;
  });
  assert.equal(c.s.goal(two).state, 'BLOCKED', c.s.goal(two).reason);
  assert.match(c.s.goal(two).reason, /answer\.txt changed after the checks started/);
  assert.match(c.get('answer.txt'), /^user /);
  // Missing permission is reported before anything runs.
  assert.throws(() => fixture().submit(free), /checkout permission missing/);
});

test('files outside the granted scope are never reverted in the user repository, the user decides', async () => {
  const f = repo(),
    id = f.submit(here);
  await drive(f.s, () => (f.put('double.js', 'outside'), claim()));
  assert.equal(f.s.goal(id).state, 'AWAITING_APPROVAL');
  assert.match(f.s.goal(id).reason, /outside the granted scope.*double\.js/);
  assert.equal(f.get('double.js'), 'outside');
  f.s.resolve(f.ask(id), true, '');
  await drive(f.s, () => assert.fail());
  assert.equal(f.s.goal(id).state, 'COMPLETED', f.s.goal(id).reason);
  // Kept is not committed: a secret stays out of Git also when the user keeps the file.
  const secret = f.submit({ ...free, commit: true });
  await drive(f.s, () => (f.put('.env', 'A=1'), ok));
  f.s.resolve(f.ask(secret), true, '');
  await drive(f.s, () => assert.fail());
  assert.match(f.s.goal(secret).reason, /\.env is a sensitive file, nothing was committed/);
  assert.equal(f.git('ls-files', '.env'), '');
});

test('edits of an interrupted turn still belong to the task when it goes on', async () => {
  const f = repo(),
    id = f.submit(here),
    calls = [];
  const lost = fake(() => (f.put('double.js', 'partial'), Promise.reject(Error('provider exit 1'))));
  tick(f.s, (goal, owner) => calls.push(run(f.s, goal, owner, lost, check)));
  await Promise.all(calls);
  assert.ok(['BLOCKED', 'FAILED'].includes(f.s.goal(id).state), f.s.goal(id).state);
  f.s.control(id, 'amend', 'go on');
  await drive(f.s, () => claim());
  const g = f.s.goal(id);
  assert.deepEqual(g.p.candidate.changes.map((c) => c.path), ['answer.txt', 'double.js']);
});

test('cancelling leaves the files of the user and of the agent in place', async () => {
  const f = repo(),
    id = f.submit(free);
  f.put('mine.txt', 'mine');
  await drive(f.s, () => (f.put('new.txt', 'x'), f.s.control(id, 'cancel'), ok));
  assert.ok(['CANCELLED', 'STOPPING'].includes(f.s.goal(id).state));
  assert.deepEqual([f.get('mine.txt'), f.get('new.txt')], ['mine', 'x']);
});

test('unusual repositories: nested repository, detached HEAD, no commit yet', async () => {
  const f = repo();
  mkdirSync(join(f.repo, 'vendor'));
  execFileSync('git', ['init', '-q'], { cwd: join(f.repo, 'vendor') });
  f.put('vendor/a.txt', 'nested');
  f.git('checkout', '-q', '--detach');
  const id = f.submit(here);
  await drive(f.s, () => claim());
  assert.equal(f.s.goal(id).state, 'COMPLETED', f.s.goal(id).reason);
  const commit = f.submit({ ...free, commit: true });
  await drive(f.s, () => (f.put('new.txt', 'x'), ok));
  assert.match(f.s.goal(commit).reason, /detached HEAD/);
  const bare = resolve(f.root, 'fresh');
  mkdirSync(bare);
  execFileSync('git', ['init', '-q'], { cwd: bare });
  f.s.register('fresh', bare, { native: true, write: ['**'], checkout: true });
  assert.throws(() => f.s.submit('fresh', 'k', free), /no commit yet/);
});

test('the proposed policy works in the repository and does not object to local changes', () => {
  const f = repo(),
    d = detect(f.repo, f.home);
  assert.deepEqual([d.policy.checkout, d.clean], [true, false]);
  assert.match(d.notes.join('\n'), /1 files have uncommitted changes/);
  assert.ok(readdirSync(f.repo).includes('example.txt'));
});

test('a goal from before 0.6.1 with the old 80% limit keeps its session, a limit the user sets still counts', async () => {
  const f = repo(),
    id = f.submit(here);
  await drive(f.s, () => claim());
  const old = f.s.goal(id);
  assert.equal(old.p.rights.maxUsage, 100);
  old.p.rights.maxUsage = 80;
  f.s.save(old);
  f.s.control(id, 'amend', 'more');
  await drive(f.s, (_role, _prompt, _signal, r) => (assert.deepEqual([r.mode, r.cap], ['resume', 100]), claim()));
  assert.equal(f.s.goal(id).state, 'COMPLETED', f.s.goal(id).reason);
  const low = f.submit({ ...here, policy: { maxUsage: 50 } });
  await drive(f.s, (_role, _prompt, _signal, r) => (assert.equal(r.cap, 50), claim()));
  assert.equal(f.s.goal(low).state, 'COMPLETED', f.s.goal(low).reason);
});
