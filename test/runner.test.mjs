import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { drive, fixture, ports, ready, repo, until } from './fixture.mjs';
import { run } from '../dist/runner.js';

const state = (s, id) => s.goal(id).state;
test('work outside the repository, tests, config, dotfiles, commits and branches: all finish, none is judged', async () => {
  const { s, send, path, root, git } = fixture();
  writeFileSync(join(path, 'mine.txt'), 'the user is working');
  git('add', 'mine.txt');
  const p = ports([
    (r) => {
      writeFileSync(join(root, 'dataset.csv'), 'outside');
      mkdirSync(join(path, 'tests'));
      for (const f of ['tests/x.test.js', 'package.json', '.env.local', '.gitignore', 'a.txt']) writeFileSync(join(path, f), 'new ' + f);
      git('checkout', '-q', '-b', 'feature');
      git('add', 'a.txt');
      git('commit', '-qm', 'agent work');
      return 'ok';
    },
  ]);
  const id = send('everything');
  await drive(s, p);
  const g = s.goal(id);
  assert.equal(g.state, 'COMPLETED');
  assert.ok(existsSync(join(root, 'dataset.csv')));
  assert.equal(readFileSync(join(path, 'mine.txt'), 'utf8'), 'the user is working');
  for (const f of ['a.txt', 'tests/x.test.js', 'package.json', '.env.local', '.gitignore']) assert.ok(g.changes.files.includes(f), f);
  assert.match(g.changes.git.join(), /branch main -> feature/);
});
test('a plain folder without Git, and a folder with several repositories', async () => {
  const { s, root } = fixture(),
    plain = join(root, 'plain'),
    many = join(root, 'many');
  mkdirSync(plain);
  repo(join(many, 'one'));
  repo(join(many, 'two'));
  for (const dir of [plain, many]) {
    const project = s.locate(dir),
      { id } = s.send(project.id, { text: 'x', to: 'codex', codex: {}, claude: {}, budget: {} }, {});
    await drive(s, ports([() => (writeFileSync(join(dir === many ? join(dir, 'two') : dir, 'n.txt'), 'n'), 'ok')]));
    assert.equal(state(s, id), 'COMPLETED');
    assert.deepEqual(s.goal(id).changes.files, dir === many ? ['two/n.txt'] : []);
  }
});
test('thirty rounds pass without a limit, a limit the user set stops them and can be raised', async () => {
  const rounds = (n) => Array.from({ length: n }, (_, i) => (i % 2 ? 'measured ' + i : 'try ' + i + '\nVMAX: codex_return'));
  const a = fixture(),
    long = ports([...rounds(30), 'final\nVMAX: done']);
  const id = a.send('optimize', 'claude+codex');
  await drive(a.s, long);
  assert.equal(state(a.s, id), 'COMPLETED');
  assert.equal(a.s.goal(id).turns, 31);
  const b = fixture(),
    p = ports([...rounds(4), 'final\nVMAX: done']);
  const two = b.send('optimize', 'claude+codex', { budget: { turns: 2 } });
  await drive(b.s, p);
  assert.equal(state(b.s, two), 'PAUSED');
  b.s.reply(two, '', undefined, { budget: { turns: 9 } });
  await drive(b.s, p);
  assert.equal(state(b.s, two), 'COMPLETED');
});
test('model and effort only when named, the session of the user is continued by the next task', async () => {
  const { s, send, path } = fixture(),
    mine = { id: randomUUID(), cwd: path },
    p = ports(['one', 'two']);
  send('one', 'claude', {}, { claude: mine });
  await drive(s, p);
  assert.deepEqual(s.binding(s.projects()[0].id, 'claude'), mine);
  send('two', 'claude', { claude: { model: 'claude-opus-5-6', effort: 'high' } }, { claude: s.binding(s.projects()[0].id, 'claude') });
  await drive(s, p);
  assert.deepEqual([p.calls[0].model, p.calls[0].effort], [undefined, undefined]);
  assert.deepEqual([p.calls[1].model, p.calls[1].effort], ['claude-opus-5-6', 'high']);
  assert.equal(p.calls[1].session, mine.id);
  assert.ok(!p.calls[1].own);
});
test('approvals and questions of the provider are passed on and answered, the turn goes on', async () => {
  const { s, send } = fixture();
  const p = ports([
    async (r) => {
      const asked = Promise.all([r.ask({ what: 'run npm publish' }), r.ask({ what: 'Bash rm x' })]);
      await until(() => s.goal(id).ask);
      r.progress('working', 1);
      const both = await asked;
      const q = await r.ask({ question: true, what: 'Which port?' });
      return JSON.stringify([...both.map((v) => [v.allow, v.session ?? false, v.text]), q.text]);
    },
  ]);
  const id = send('x'),
    done = drive(s, p);
  await until(() => s.db.prepare("SELECT 1 FROM events WHERE kind='progress'").get());
  assert.equal(state(s, id), 'NEEDS_APPROVAL');
  s.answer(id, { allow: true, session: true });
  await until(() => s.goal(id).ask?.what === 'Bash rm x');
  s.answer(id, { allow: false, text: 'keep it' });
  await until(() => s.goal(id).ask?.question);
  s.reply(id, '8080');
  await done;
  assert.equal(state(s, id), 'COMPLETED');
  assert.deepEqual(JSON.parse(s.goal(id).answers.codex), [[true, true, null], [false, false, 'keep it'], '8080']);
  assert.throws(() => s.answer(id, { allow: true }), /nothing to approve/);
});
test('a message during a turn does not disturb it and follows in the same session', async () => {
  const { s, send } = fixture();
  let go;
  const p = ports([() => new Promise((r) => (go = () => r('first'))), 'second']);
  const id = send('x'),
    done = drive(s, p);
  await until(() => go);
  assert.match(s.reply(id, 'and also y').queued, /Codex gets this/);
  assert.ok(s.reply(id, 'and also y').duplicate);
  go();
  await done;
  assert.deepEqual(p.calls.map((c) => c.text)[1], 'and also y');
  assert.equal(p.calls.length, 2);
  assert.equal(p.calls[0].session, p.calls[1].session);
  assert.equal(state(s, id), 'COMPLETED');
});
test('quota: used up is waited for without a call, a turn cut off by it continues, a percentage only from the user', async () => {
  const { s, send } = fixture();
  let quota = { state: 'WAITING_QUOTA', reason: 'subscription quota used up', at: 0, reset: Date.now() + 90000 };
  const limits = [];
  const p = ports([{ report: 'half', usage: null, failure: 'usage limit reached' }, 'done'], { gate: async (_a, percent) => (limits.push(percent), quota) });
  const id = send('x');
  await drive(s, p);
  assert.equal(state(s, id), 'WAITING_QUOTA');
  assert.equal(p.calls.length, 0);
  await drive(s, p);
  assert.equal(state(s, id), 'WAITING_QUOTA');
  quota = ready;
  p.gate = async () => (p.calls.length === 1 && state(s, id) === 'RUNNING' ? { ...quota, state: 'WAITING_QUOTA', reset: 1 } : quota);
  await drive(s, p, Date.now() + 100000);
  assert.equal(state(s, id), 'WAITING_QUOTA');
  p.gate = async () => ready;
  await drive(s, p, Date.now() + 100000);
  assert.equal(state(s, id), 'COMPLETED');
  assert.equal(p.calls.length, 2);
  assert.equal(p.calls[0].session, p.calls[1].session);
  assert.match(p.calls[1].text, /^The previous attempt at this was interrupted/);
  assert.deepEqual(limits, [undefined]);
});
test('unsafe billing stops before anything is sent', async () => {
  const { s, send } = fixture(),
    p = ports([], { gate: async () => ({ state: 'BLOCKED', reason: 'usage credits are on', at: 0 }) });
  const id = send('x');
  await drive(s, p);
  assert.equal(state(s, id), 'BLOCKED');
  assert.equal(p.calls.length, 0);
});
test('a lost runner: finished turns are read back, started ones continued, unsent ones sent, never twice', async () => {
  for (const [found, calls, last] of [
    [{ report: 'was finished', usage: null }, 1, 'was finished'],
    ['lost', 2, 'after'],
    ['unsent', 2, 'after'],
  ]) {
    const { s, send } = fixture();
    let sent = false;
    const p = ports([(r) => ((sent = true), new Promise((_, bad) => r.signal.addEventListener('abort', () => bad(Error('stopped'))))), 'after'], { recover: async () => found });
    const id = send('the task');
    const g = s.goal(id);
    g.owner = 'gone';
    s.save(g);
    void run(s, id, 'gone', p);
    await until(() => sent);
    // The daemon takes the goal away from the lost runner.
    const cut = s.goal(id);
    Object.assign(cut, { owner: null, pid: null });
    s.save(cut);
    await drive(s, p);
    assert.equal(state(s, id), 'COMPLETED');
    assert.equal(s.goal(id).answers.codex, last);
    assert.equal(p.calls.length, calls);
    if (found === 'lost') assert.doesNotMatch(p.calls[1].text, /the task/);
    if (found === 'unsent') assert.match(p.calls[1].text, /the task/);
    if (calls > 1) assert.equal(p.calls[0].session, p.calls[1].session);
  }
});
test('cancel and pause wait for the native turn to end, then hold', async () => {
  for (const op of ['cancel', 'pause']) {
    const { s, send } = fixture();
    let ended = false,
      sent = false;
    const p = ports([(r) => ((sent = true), new Promise((_, bad) => r.signal.addEventListener('abort', () => bad(Error('stopped'))))), 'later'], {
      settle: async () => ({ ended, reason: ended ? 'stopped' : 'Codex is still working' }),
    });
    const id = send('x'),
      first = drive(s, p);
    await until(() => sent);
    s.stop(id, op);
    assert.equal(state(s, id), 'STOPPING');
    await first;
    await drive(s, p);
    assert.equal(s.goal(id).reason, 'Codex is still working');
    assert.throws(() => s.reply(id, 'y'), /still being stopped/);
    ended = true;
    await drive(s, p, Date.now() + 100000);
    assert.equal(state(s, id), op === 'cancel' ? 'CANCELLED' : 'PAUSED');
    if (op === 'pause') {
      s.resume(id);
      await drive(s, p);
      assert.equal(state(s, id), 'COMPLETED');
      assert.equal(p.calls[0].session, p.calls[1].session);
    }
  }
});
test('a window that does not take the message is tried again, it counts no turn', async () => {
  const { s, send, path } = fixture(),
    mine = { id: randomUUID(), cwd: path };
  const p = ports([{ wait: 'the open Codex window did not take the message' }, 'ok']);
  const id = send('x', 'codex', {}, { codex: mine });
  await drive(s, p);
  assert.equal(state(s, id), 'WAITING_SESSION');
  assert.equal(s.goal(id).turns, 0);
  await drive(s, p, Date.now() + 100000);
  assert.equal(state(s, id), 'COMPLETED');
  assert.equal(p.calls[1].text, p.calls[0].text);
});
test('one session takes one message at a time, different sessions of a project work side by side', async () => {
  const { s, send, path } = fixture(),
    mine = { id: randomUUID(), cwd: path };
  let go;
  const p = ports([() => new Promise((r) => (go = () => r('a'))), 'c', 'b']);
  const a = send('a', 'codex', {}, { codex: mine }),
    first = drive(s, p);
  await until(() => go);
  const b = send('b', 'codex', {}, { codex: mine }),
    c = send('c', 'codex');
  await drive(s, p);
  assert.deepEqual([state(s, a), state(s, b), state(s, c)], ['RUNNING', 'WAITING_SESSION', 'COMPLETED']);
  go();
  await first;
  await drive(s, p, Date.now() + 100000);
  assert.equal(state(s, b), 'COMPLETED');
});
test('a new session in VS Code is opened once, also when the runner is lost while it opens', async () => {
  const { s, send } = fixture();
  let made = 0;
  const p = ports(['ok'], { create: async (_s, _p, _a, _c, cwd) => (made++, { id: randomUUID(), cwd }) });
  const id = send('x', 'claude', { claude: { session: 'new' } });
  const g = s.goal(id);
  g.opening = true;
  s.save(g);
  await drive(s, p);
  assert.equal(state(s, id), 'WAITING_SESSION');
  assert.equal(made, 0);
  s.reply(id, '', undefined, { choice: { session: 'new' } });
  await drive(s, p);
  assert.equal(state(s, id), 'COMPLETED');
  assert.equal(made, 1);
});
test('a failed turn keeps the partial answer and continues in the same session on resume', async () => {
  const { s, send } = fixture(),
    p = ports([{ report: 'partial', usage: null, failure: 'Codex turn failed: network' }, 'all']);
  const id = send('x');
  await drive(s, p);
  assert.equal(state(s, id), 'BLOCKED');
  assert.equal(s.goal(id).answers.codex, 'partial');
  s.resume(id);
  await drive(s, p);
  assert.equal(state(s, id), 'COMPLETED');
  assert.equal(p.calls[0].session, p.calls[1].session);
});
