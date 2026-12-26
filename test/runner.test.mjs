import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { drive, fixture, ports, ready, repo, until } from './fixture.mjs';
import { mailbox, registry } from '../dist/bridge.js';
import * as claude from '../dist/claude.js';
import { run } from '../dist/runner.js';
import { list, show } from '../dist/session.js';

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
// A turn that works until it is stopped.
const working = (seen) => (r) => (seen(r), new Promise((_, bad) => r.signal.addEventListener('abort', () => bad(Error('stopped')))));
test('a message that cannot wait stops the turn and goes out next in the same session, unlike a queued one', async () => {
  const { s, send } = fixture();
  let sent = false,
    settled = 0;
  const p = ports([working(() => (sent = true)), 'both done'], { settle: async () => ({ ended: ++settled > 1, reason: 'still stopping' }) });
  const id = send('the task'),
    first = drive(s, p);
  await until(() => sent);
  assert.match(s.reply(id, 'later').queued, /when the running turn ends/);
  assert.equal(state(s, id), 'RUNNING');
  assert.match(s.reply(id, 'and use blue', undefined, { now: true }).interrupted, /Codex gets this/);
  assert.equal(state(s, id), 'STOPPING');
  await first;
  await drive(s, p);
  assert.equal(s.goal(id).reason, 'still stopping');
  // More can be said while the turn is being stopped.
  assert.ok(s.reply(id, 'not red').interrupted);
  await drive(s, p, Date.now() + 100000);
  assert.equal(state(s, id), 'QUEUED');
  await drive(s, p);
  assert.equal(state(s, id), 'COMPLETED');
  assert.equal(p.calls.length, 2);
  assert.equal(p.calls[1].text, 'later\n\nand use blue\n\nnot red');
  assert.equal(p.calls[0].session, p.calls[1].session);
  assert.equal(s.goal(id).next, undefined);
  assert.equal(s.goal(id).after, undefined);
});
test('a queued message can be sent at once after all, and goes out only once', async () => {
  for (const text of ['and y', '']) {
    const { s, send } = fixture();
    let sent = false;
    const p = ports([working(() => (sent = true)), 'ok']);
    const id = send('x'),
      first = drive(s, p);
    await until(() => sent);
    assert.throws(() => s.reply(id, '', undefined, { now: true }), /nothing to say/);
    s.reply(id, 'and y');
    assert.ok(s.reply(id, text, undefined, { now: true }).interrupted);
    await first;
    await drive(s, p);
    await drive(s, p);
    assert.equal(state(s, id), 'COMPLETED');
    assert.equal(p.calls[1].text, 'and y');
  }
});
test('an interrupting message is never lost: turn not started, done by itself, stopped by hand, open question, other agent', async () => {
  const cases = {
    unstarted: { settle: { ended: true, unstarted: true, reason: 'x' }, text: /^the task\n\n(?:If you need .*\n\n)?NEW/ },
    done: { end: 'the first answer', text: /^NEW$/ },
    byHand: { end: { report: '', usage: null, failure: 'Codex turn interrupted' }, text: /^NEW$/ },
    question: { ask: true, text: /^NEW$/ },
    other: { to: 'claude', text: /^the task[^]*NEW/ },
  };
  for (const [name, c] of Object.entries(cases)) {
    const { s, send } = fixture();
    let go;
    const p = ports([
      (r) =>
        new Promise((ok, bad) => {
          go = () => ok(c.end);
          if (!c.end) r.signal.addEventListener('abort', () => bad(Error('stopped')));
          if (c.ask) r.ask({ question: true, what: 'Which?' }).catch(() => {});
        }),
      'ok',
    ], c.settle ? { settle: async () => c.settle } : {});
    const id = send('the task'),
      first = drive(s, p);
    await until(() => go && (!c.ask || s.goal(id).ask));
    s.reply(id, 'NEW', c.to, { now: true });
    if (c.end) go();
    await first;
    for (let i = 0; i < 3 && state(s, id) !== 'COMPLETED'; i++) await drive(s, p);
    assert.equal(state(s, id), 'COMPLETED', name);
    assert.equal(p.calls.length, 2, name);
    assert.match(p.calls[1].text, c.text, name);
    assert.equal(p.calls[1].agent, c.to ?? 'codex', name);
    assert.equal(s.goal(id).turns, name === 'unstarted' ? 1 : 2, name);
  }
});
test('what is said while the session is being opened goes along with the first message', async () => {
  const { s, send } = fixture(),
    p = ports(['ok']),
    attach = p.attach;
  let opened = 0;
  p.attach = async (...args) => {
    if (!opened++) s.reply(id, 'and also y');
    return attach(...args);
  };
  const id = send('x');
  await drive(s, p);
  assert.equal(state(s, id), 'COMPLETED');
  assert.equal(p.calls.length, 1);
  assert.match(p.calls[0].text, /^x[^]*and also y/);
});
test('nothing is checked before a message. A turn cut off by the quota is continued when it is back', async () => {
  const { s, send } = fixture();
  let asked = 0;
  const p = ports([{ report: 'half', usage: null, failure: 'usage limit reached' }, 'done'], {
    gate: async () => (asked++, { state: 'WAITING_QUOTA', reason: 'subscription quota used up', at: 0, reset: Date.now() + 90000 }),
  });
  const id = send('x');
  await drive(s, p);
  assert.equal(state(s, id), 'WAITING_QUOTA');
  await drive(s, p);
  assert.equal(p.calls.length, 1);
  await drive(s, p, Date.now() + 100000);
  assert.equal(state(s, id), 'COMPLETED');
  assert.equal(p.calls.length, 2);
  assert.equal(p.calls[0].session, p.calls[1].session);
  assert.match(p.calls[1].text, /^The previous attempt at this was interrupted/);
  assert.equal(asked, 1);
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
test('a closed Claude session of the user goes on in the background with its own ID and stays the user\'s', async () => {
  const { s, send, project, path } = fixture(),
    mine = { id: randomUUID(), cwd: path },
    seen = [];
  registry.read = () => [];
  const p = ports(['ok', 'more'], {
    attach: async (home, _agent, session, start) => {
      seen.push(start.away);
      const at = await claude.attach(home, session, start.cwd, start.away);
      return { ...at, run: async () => ({ report: 'ok', usage: null }) };
    },
  });
  const id = send('x', 'claude', {}, { claude: mine });
  await drive(s, p);
  assert.equal(state(s, id), 'COMPLETED');
  const row = () => ({ ...s.db.prepare('SELECT session,surface FROM runs WHERE goal=? ORDER BY rowid DESC LIMIT 1').get(id) });
  assert.deepEqual(row(), { session: mine.id, surface: 'background' });
  assert.equal(s.binding(project, 'claude').id, mine.id);
  assert.equal(s.goal(id).sessions.claude.background, undefined);

  // Opened again: a tab from before the end of that turn does not know it, a later one does.
  const ended = s.away(mine.id);
  mailbox(s.home);
  const tab = (startedAt) => {
    registry.read = () => [{ sessionId: mine.id, cwd: path, kind: 'interactive', name: 'mine', pid: 1, startedAt }];
    writeFileSync(join(s.home, 'bridge/live', mine.id + '.json'), JSON.stringify({ session: mine.id, cwd: path, status: 'idle', at: Date.now(), started: 1, version: 9, turns: 1 }));
  };
  tab(ended - 1);
  s.reply(id, 'more');
  await drive(s, p);
  assert.equal(state(s, id), 'WAITING_SESSION');
  assert.match(s.goal(id).reason, /does not know that turn. Close the tab/);
  assert.equal(s.goal(id).turns, 1);
  tab(ended + 1);
  s.resume(id);
  await drive(s, p);
  assert.equal(state(s, id), 'COMPLETED');
  assert.deepEqual(row(), { session: mine.id, surface: 'panel' });
  assert.deepEqual(seen, [0, ended, ended]);

  // Only a session Nexus made itself is no choice for the user.
  const flag = () => list(s, s.project(project), 'claude').sessions.find((v) => v.open).background;
  assert.equal(flag(), undefined);
  mine.id = s.goal(id).sessions.claude.id = randomUUID();
  tab(1);
  send('y', 'claude', {}, { claude: { ...mine, background: true } });
  assert.equal(flag(), true);
});
test('a session is not opened in VS Code while a turn without a window runs in it', async () => {
  const { s, send, path } = fixture(),
    session = { id: randomUUID(), cwd: path },
    code = process.env.LOCALAPPDATA;
  registry.read = () => [];
  // No VS Code to be found here, so the test can never open one.
  process.env.LOCALAPPDATA = path;
  try {
    const id = send('x', 'claude', {}, { claude: session });
    await assert.rejects(show(s, 'claude', session), /VS Code not found/);
    s.tx(() => s.save({ ...s.goal(id), delivery: { session: session.id } }));
    await assert.rejects(show(s, 'claude', session), /Open it when that has ended/);
  } finally {
    process.env.LOCALAPPDATA = code;
  }
});
test('a cut-in asks for the Claude session, also when the work goes from or to Codex', () => {
  const { s, send, path } = fixture(),
    asked = (to, target) => {
      const session = { id: randomUUID(), cwd: path };
      s.reply(send('x', to, {}, { claude: session }), 'y', target, { now: true });
      return existsSync(join(s.home, 'bridge/cancel', session.id + '.json'));
    };
  assert.deepEqual([asked('claude'), asked('claude', 'codex'), asked('codex', 'claude'), asked('codex')], [true, true, true, false]);
});
