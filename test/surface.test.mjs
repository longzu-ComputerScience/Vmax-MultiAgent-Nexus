import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drive, fixture, ports, until } from './fixture.mjs';
import { mailbox, registry } from '../dist/bridge.js';
import * as claude from '../dist/claude.js';
import { move, show } from '../dist/session.js';
import { view } from '../dist/store.js';

// Where a session works is the choice of the user. VS Code and Claude are simulated here.
const state = (s, id) => s.goal(id).state;
// A Claude session of the user, with or without its tab, and the runner with the real rules for it.
function desk(answers = []) {
  const f = fixture(),
    { s, path } = f,
    mine = { id: randomUUID(), cwd: path },
    shown = [];
  mailbox(s.home);
  const tab = (more = {}) => {
    registry.read = () => [{ sessionId: mine.id, cwd: path, kind: 'interactive', name: 'mine', pid: 1, startedAt: Date.now(), status: 'idle', ...more }];
    writeFileSync(join(s.home, 'bridge/live', mine.id + '.json'), JSON.stringify({ session: mine.id, cwd: path, status: 'idle', at: Date.now(), started: 1, version: 9, turns: 1, ...more }));
  };
  const close = () => (registry.read = () => []);
  close();
  const p = ports(answers, {
    attach: async (home, _agent, session, start) => {
      const at = await claude.attach(home, session, start.cwd, start.away);
      if (at.wait) return at;
      const fake = await ports(answers, {}).attach(home, 'claude', { ...at.session, surface: at.own ? 'background' : 'panel' }, start);
      return { ...at, run: (r) => (p.calls.push({ session: at.session.id, own: at.own, text: r.text }), fake.run(r)) };
    },
    show: async (_s, _agent, session) => {
      shown.push(session.id);
      if (!p.opens) throw Error('it did not open');
      tab();
    },
  });
  const runs = (id) => s.db.prepare('SELECT session,surface,state FROM runs WHERE goal=? ORDER BY rowid').all(id).map((r) => ({ ...r }));
  return { ...f, mine, tab, close, p, shown, runs };
}
// Later and later, as the daemon would look again.
const again = async (s, p, times = 3) => {
  for (let i = 1; i <= times; i++) await drive(s, p, Date.now() + i * 120000);
};
test('a closed Claude session never goes on in the background by itself: the user is asked, a no changes nothing, a yes stays', async () => {
  const { s, send, project, mine, tab, p, shown, runs } = desk(['ok', 'more', 'next']);
  const id = send('x', 'claude', {}, { claude: mine });
  await drive(s, p);
  assert.equal(state(s, id), 'WAITING_SESSION');
  assert.match(view(s.goal(id)).decide, new RegExp('surface ' + id + ' background .* or surface ' + id + ' panel'));
  // Nobody answers, or the answer is no: it waits, however often it looks.
  await again(s, p);
  assert.deepEqual([state(s, id), p.calls, runs(id), shown, s.surface(mine.id)], ['WAITING_SESSION', [], [], [], undefined]);

  s.move(mine.id, 'background', id);
  await drive(s, p);
  assert.equal(state(s, id), 'COMPLETED');
  assert.deepEqual(runs(id), [{ session: mine.id, surface: 'background', state: 'RETURNED' }]);
  assert.deepEqual([view(s.goal(id)).surface, view(s.goal(id)).decide], ['background', undefined]);
  // It stays the session of the user, and the choice holds: an open tab does not change it, the next task neither.
  assert.equal(s.binding(project, 'claude').id, mine.id);
  assert.equal(s.goal(id).sessions.claude.background, undefined);
  tab();
  s.reply(id, 'more');
  await drive(s, p);
  const next = send('y', 'claude', {}, { claude: s.binding(project, 'claude') });
  await drive(s, p);
  assert.deepEqual([...runs(id), ...runs(next)].map((r) => r.surface), ['background', 'background', 'background']);
  assert.deepEqual(shown, []);
});
test('the tab of a session that works in VS Code is gone: opened again once, else it waits and says what to decide', async () => {
  const { s, send, mine, tab, close, p, shown, runs } = desk(['one', 'two', 'three']);
  tab();
  const id = send('x', 'claude', {}, { claude: mine });
  await drive(s, p);
  assert.equal(view(s.goal(id)).surface, 'panel');
  // The case of 28 December: at that moment no process held the session, a new one was just starting.
  close();
  p.opens = true;
  s.reply(id, 'go on');
  await drive(s, p);
  assert.deepEqual([state(s, id), shown.length], ['COMPLETED', 1]);

  close();
  p.opens = false;
  s.reply(id, 'and on');
  await drive(s, p);
  assert.deepEqual([state(s, id), s.goal(id).reason, shown.length], ['WAITING_SESSION', 'it did not open', 2]);
  assert.ok(view(s.goal(id)).decide);
  await again(s, p);
  assert.deepEqual([state(s, id), shown.length], ['WAITING_SESSION', 2]);
  // Opened by hand after all.
  tab();
  await again(s, p, 1);
  assert.equal(state(s, id), 'COMPLETED');
  assert.deepEqual(runs(id).map((r) => r.surface + ' ' + r.state), ['panel RETURNED', 'panel RETURNED', 'panel RETURNED']);
  assert.deepEqual(new Set(runs(id).map((r) => r.session)), new Set([mine.id]));
  assert.deepEqual(p.calls.map((c) => c.text.match(/^(x|go on|and on)/)[0]), ['x', 'go on', 'and on']);
});
test('from VS Code to the background and back in the middle of the work: one turn at a time, same session, nothing lost or sent twice', async () => {
  const running = [];
  // A turn that works until it is stopped. `heard`: the model has answered, so its work is in the history.
  const work = (heard) => (r) => new Promise((_, bad) => {
    running.push(r);
    if (heard) r.heard();
    r.signal.addEventListener('abort', () => (running.splice(running.indexOf(r), 1), bad(Error('stopped'))));
  });
  const { s, send, mine, tab, p, shown, runs } = desk([work(false), work(true), work(true), 'all done']);
  let unstarted = false;
  p.settle = async (_h, d) => ({ ended: !running.length, reason: 'still stopping', unstarted: d.own ? !d.heard : unstarted });
  p.opens = true;
  tab();
  const id = send('the task', 'claude', {}, { claude: mine });
  const go = async (n) => {
    const jobs = [drive(s, p)];
    await until(() => p.calls.length === n && running.length === 1);
    return jobs[0];
  };
  const stopped = async (first) => {
    await first;
    assert.equal(running.length, 0);
  };
  let turn = go(1);
  await until(() => running.length === 1);
  // To the background.
  const v = s.move(mine.id, 'background', id);
  assert.deepEqual([v.state, v.surface], ['STOPPING', 'background']);
  assert.match(v.reason, /in VS Code, then it goes on in the background/);
  await stopped(turn);
  await until(() => !s.goal(id).owner);
  await drive(s, p);
  turn = go(2);
  await until(() => running.length === 1);
  assert.equal(s.goal(id).delivery.own, true);
  await until(() => s.goal(id).delivery.heard);
  // And back. The tab from before does not know that turn, so it is opened again.
  s.move(mine.id, 'panel', id);
  await stopped(turn);
  await drive(s, p);
  tab({ startedAt: s.away(mine.id) - 1 });
  turn = go(3);
  await until(() => running.length === 1);
  assert.deepEqual([shown.length, s.goal(id).delivery.own], [1, undefined]);
  // Once more to the background, where it ends.
  s.move(mine.id, 'background', id);
  await stopped(turn);
  await drive(s, p);
  await drive(s, p);
  assert.equal(state(s, id), 'COMPLETED');
  assert.deepEqual(runs(id), ['panel STOPPED', 'background STOPPED', 'panel STOPPED', 'background RETURNED'].map((v) => ({ session: mine.id, surface: v.split(' ')[0], state: v.split(' ')[1] })));
  assert.equal(p.calls.filter((c) => c.text.startsWith('the task')).length, 1);
  assert.ok(p.calls.slice(1).every((c) => c.text.startsWith('The previous attempt at this was interrupted')));
  assert.equal(s.db.prepare("SELECT count(*) n FROM events WHERE goal=? AND kind='surface'").get(id).n, 3);
});
test('moved before the first answer: the task goes out whole. Done before the stop: it is not done again. Paused: it stays paused', async () => {
  let release;
  const until1 = (r) => new Promise((ok, bad) => ((release = ok), r.signal.addEventListener('abort', () => bad(Error('stopped')))));
  const a = desk([until1, 'done']);
  a.p.settle = async (_h, d) => ({ ended: true, reason: 'stopped', unstarted: !d.heard });
  a.p.opens = true;
  a.s.move(a.mine.id, 'background');
  const id = a.send('the task', 'claude', {}, { claude: a.mine });
  const first = drive(a.s, a.p);
  await until(() => a.p.calls.length === 1);
  a.s.move(a.mine.id, 'panel', id);
  await first;
  await drive(a.s, a.p);
  await drive(a.s, a.p);
  assert.equal(state(a.s, id), 'COMPLETED');
  assert.ok(a.p.calls[1].text.startsWith('the task') && !a.p.calls[1].own);
  // A turn without any answer left nothing a tab would have to read.
  assert.deepEqual([a.runs(id).map((r) => r.state), a.s.away(a.mine.id)], [['REFUSED', 'RETURNED'], 0]);

  const b = desk([until1]);
  b.tab();
  const done = b.send('x', 'claude', {}, { claude: b.mine });
  const turn = drive(b.s, b.p);
  await until(() => b.p.calls.length === 1);
  // The answer was already on its way when the stop was asked for.
  release('finished in time');
  b.s.move(b.mine.id, 'background', done);
  await turn;
  await drive(b.s, b.p);
  assert.deepEqual([state(b.s, done), b.p.calls.length, b.s.goal(done).answers.claude], ['COMPLETED', 1, 'finished in time']);

  const c = desk([]);
  const held = c.send('x', 'claude', {}, { claude: c.mine });
  c.s.stop(held, 'pause');
  c.s.move(c.mine.id, 'background', held);
  await again(c.s, c.p);
  assert.deepEqual([state(c.s, held), c.p.calls.length], ['PAUSED', 0]);
  // Waiting for the quota is no question about the place, and a move does not end it.
  c.s.tx(() => c.s.save({ ...c.s.goal(held), decide: true, due: Date.now() + 1e9 }, { state: 'WAITING_QUOTA', reason: 'used up' }));
  const v = c.s.move(c.mine.id, 'panel', held);
  assert.deepEqual([v.state, v.surface, v.decide], ['WAITING_QUOTA', 'panel', undefined]);
});
test('a message for the background waits while a turn runs in the open window of the same session', async () => {
  const { s, send, mine, tab, p } = desk(['ok']);
  s.move(mine.id, 'background');
  tab({ status: 'busy' });
  const id = send('x', 'claude', {}, { claude: mine });
  assert.equal(view({ ...s.goal(id), delivery: {} }).surface, 'panel');
  await drive(s, p);
  assert.deepEqual([state(s, id), p.calls.length, view(s.goal(id)).decide], ['WAITING_SESSION', 0, undefined]);
  tab();
  await again(s, p, 1);
  assert.deepEqual([state(s, id), p.calls[0].own], ['COMPLETED', true]);
});
test('only the idle process of a VS Code tab that is behind is ended, nothing else', async () => {
  const { s, mine, tab } = desk();
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }),
    gone = new Promise((r) => child.once('exit', r)),
    now = Date.now(),
    old = { pid: child.pid, startedAt: now - 1000 };
  try {
    const alive = () => child.exitCode === null && child.signalCode === null;
    tab({ ...old, status: 'busy' });
    claude.endTab(s.home, mine.id, now);
    // Claude Code and the bridge can be a moment apart.
    tab(old);
    const [quiet] = registry.read();
    registry.read = () => [{ ...quiet, status: 'busy' }];
    claude.endTab(s.home, mine.id, now);
    tab({ pid: child.pid, startedAt: now + 1000 });
    claude.endTab(s.home, mine.id, now);
    tab(old);
    const one = registry.read();
    registry.read = () => [...one, { ...one[0], pid: 1 }];
    claude.endTab(s.home, mine.id, now);
    // A terminal, or a window without the bridge.
    registry.read = () => one;
    rmSync(join(s.home, 'bridge/live', mine.id + '.json'));
    claude.endTab(s.home, mine.id, now);
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(alive());
    tab(old);
    claude.endTab(s.home, mine.id, now);
    await gone;
  } finally {
    child.kill();
  }
});
test('the history file tells the folder after a rename, and which sessions VS Code does not open', async () => {
  const { s, path, root, send } = fixture(),
    { USERPROFILE, LOCALAPPDATA } = process.env,
    old = join(root, 'old name'),
    file = (id, lines) => {
      const dir = join(root, '.claude/projects', path.replace(/[^a-z0-9]/gi, '-'));
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, id + '.jsonl'), lines.map((v) => JSON.stringify(v)).join('\n'));
      return id;
    };
  // No VS Code to be found here, so the test can never open one.
  Object.assign(process.env, { USERPROFILE: root, LOCALAPPDATA: root });
  mkdirSync(join(root, 'Programs/Microsoft VS Code'), { recursive: true });
  writeFileSync(join(root, 'Programs/Microsoft VS Code/Code.exe'), 'not a program');
  registry.read = () => [];
  try {
    const long = { type: 'user', text: 'said "cwd":"C:\\\\nowhere" '.repeat(20000), entrypoint: 'claude-vscode', cwd: old };
    const renamed = file(randomUUID(), [{ entrypoint: 'claude-vscode', cwd: old }, long, { cwd: path }, { cwd: join(path, 'sub') }]);
    assert.equal(claude.folderOf(renamed), path);
    assert.ok(claude.openable(renamed));
    const gone = file(randomUUID(), [{ entrypoint: 'claude-vscode', cwd: old }]);
    // Windows would say that Code.exe does not exist.
    await assert.rejects(show(s, 'claude', { id: gone, cwd: claude.folderOf(gone) }), /the folder of this session is gone: .*old name/);
    // The choice holds, and the answer says plainly that the tab did not open.
    const result = await move(s, gone, 'panel');
    assert.deepEqual([result.surface, result.opened, s.surface(gone)], ['panel', false, 'panel']);
    assert.match(result.problem, /the folder of this session is gone/);

    // Refused before the running turn is stopped.
    const made = file(randomUUID(), [{ entrypoint: 'sdk-cli', cwd: path }]),
      id = send('x', 'claude', {}, { claude: { id: made, cwd: path, background: true } });
    s.tx(() => s.save({ ...s.goal(id), delivery: { session: made, own: true } }, { state: 'RUNNING', reason: 'working' }));
    await assert.rejects(move(s, id, 'panel'), /started without a window.*claude --resume/);
    assert.deepEqual([state(s, id), s.surface(made)], ['RUNNING', undefined]);
  } finally {
    Object.assign(process.env, { USERPROFILE, LOCALAPPDATA });
  }
});
