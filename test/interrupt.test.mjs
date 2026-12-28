import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, ready, until } from './fixture.mjs';
import { mailbox, registry } from '../dist/bridge.js';
import * as claude from '../dist/claude.js';
import { tick } from '../dist/daemon.js';
import { live, run } from '../dist/runner.js';
import { view } from '../dist/store.js';

// Store, daemon, runner, mailbox and mod are the real ones. Only the engine of the Claude panel is played,
// the way Claude Code 2.1.358 was seen to behave: a stop from a plugin moves a running command to the
// background and its end starts a turn, a Stop by the user keeps plugin messages out until the user sends
// something, a message for a busy session waits inside, a background agent keeps the session "busy".
const open = [];
registry.read = () => open.map((p) => ({ sessionId: p.id, cwd: p.cwd, kind: 'interactive', name: 'mine', pid: 1 }));
async function panel(home, cwd) {
  const { register } = await import('../bridge/hooks/register.js?' + randomUUID());
  const hooks = {},
    root = mailbox(home).root,
    path = (v) => join(root, v.slice('C:/hub/bridge'.length)),
    next = async (e) => e,
    queue = [];
  register((name, fn) => (hooks[name] = fn));
  const p = { id: randomUUID(), cwd, turn: null, turns: [], requests: [], latched: false, agents: 0, status: 'idle', command: 0 };
  const state = async () => {
    const status = p.turn || p.agents ? 'busy' : 'idle';
    if (status !== p.status) await hooks['session.state']($, { status: (p.status = status) }, next);
  };
  const start = async (text, who) => {
    const t = (p.turn = { id: randomUUID(), text, who, at: Date.now() });
    p.turns.push(t);
    await state();
    await hooks['turn.start']($, { text, turnId: t.id }, next);
    // A turn stopped at its start never reaches the model.
    if (p.turn !== t) return;
    await hooks['turn.step']($, { turnId: t.id }, async function* () {
      p.requests.push(t);
    }).next();
  };
  const end = async (reason, answer = '') => {
    const t = p.turn;
    p.turn = null;
    Object.assign(t, { reason, end: Date.now() });
    await hooks['turn.complete']($, { turnId: t.id, reason, answer, usage: { input_tokens: 1, output_tokens: 1 } }, next);
    await state();
    const q = queue.shift();
    if (q) await start(q.text, q.who).then(q.done);
  };
  const enter = (text, who) => (p.turn ? new Promise((done) => queue.push({ text, who, done })) : start(text, who));
  const $ = {
    env: { get: async () => 'C:/hub/bridge' },
    ui: { status() {} },
    clock: { now: async () => Date.now(), every: (_, fn) => (p.timer = setInterval(() => fn().catch(() => {}), 60)) },
    fs: {
      stat: async (f) => {
        const st = lstatSync(path(f));
        return { isLink: false, realPath: f, kind: st.isDirectory() ? 'dir' : 'file', size: st.size };
      },
      read: async (f) => readFileSync(path(f), 'utf8'),
      write: async (f, v) => writeFileSync(path(f), v),
      exists: async (f) => existsSync(path(f)),
      rename: async (a, b) => renameSync(path(a), path(b)),
      list: async (f) => readdirSync(path(f)).map((name) => ({ name })),
    },
    session: { id: async () => p.id, root: async () => cwd, model: async () => 'm', turns: async () => 0, usage: async () => ({ startedAt: 1 }) },
    turn: {
      abort: async ({ turnId }) => {
        if (p.turn?.id !== turnId) throw Error('not the running turn');
        if (p.command) setTimeout(() => enter('<task-notification>\nthe command has ended', 'notification'), p.command);
        p.command = 0;
        await end('aborted');
      },
    },
    prompt: { submit: async ({ text }) => (p.latched ? { drop: 'the session was stopped and nobody has sent input since' } : (await enter(text, 'nexus'), { text })) },
  };
  Object.assign(p, {
    user: (text) => ((p.latched = false), enter(text, 'user')),
    stop: () => ((p.latched = true), (p.command = 0), p.turn && end('aborted')),
    answer: (text) => end('answer', text),
    agent: (n) => ((p.agents = n), state()),
    nexus: () => p.turns.filter((t) => t.who === 'nexus'),
  });
  await hooks['session.start']($, {}, next);
  open.push(p);
  return p;
}
async function hub(t, panels = 1) {
  const f = fixture(),
    list = [];
  for (let i = 0; i < panels; i++) list.push(await panel(f.s.home, f.path));
  const jobs = new Set(),
    ports = { ...live, gate: async () => ready };
  const daemon = setInterval(() => tick(f.s, (id, owner) => { const j = run(f.s, id, owner, ports).finally(() => jobs.delete(j)); jobs.add(j); }), 50);
  t.after(async () => {
    clearInterval(daemon);
    for (const p of list) {
      clearInterval(p.timer);
      open.splice(open.indexOf(p), 1);
    }
    f.s.db.exec("UPDATE goals SET state='CANCELLED',data=json_set(data,'$.state','CANCELLED','$.owner',NULL)");
    await Promise.all(jobs);
  });
  const go = (text, p = list[0]) => f.send(text, 'claude', {}, { claude: { id: p.id, cwd: f.path } });
  const runs = (id) => f.s.db.prepare('SELECT state FROM runs WHERE goal=? ORDER BY started,rowid').all(id).map((r) => r.state);
  return { ...f, list, p: list[0], go, runs, goal: (id) => f.s.goal(id) };
}
const now = { now: true };
const parallel = { concurrency: true };

test('messages into an open Claude window', parallel, async (t) => {
  await Promise.all([
    t.test('a cut-in comes before the turn that a command cut off by the stop starts on its own', async (t) => {
      const { s, p, go, goal, runs } = await hub(t),
        id = go('the task');
      await until(() => p.requests.length === 1);
      p.command = 60;
      const asked = Date.now();
      s.reply(id, 'use blue', undefined, now);
      await until(() => p.requests.some((r) => r.text.includes('use blue')), 15000);
      t.diagnostic('from reply --now to the model: ' + (Date.now() - asked) + ' ms');
      assert.deepEqual(p.requests.map((r) => r.who), ['nexus', 'nexus']);
      assert.equal(p.turns.filter((r) => r.who === 'notification').length, 1);
      await p.answer('blue it is');
      await until(() => goal(id).state === 'COMPLETED');
      assert.equal(goal(id).answers.claude, 'blue it is');
      assert.deepEqual(runs(id), ['STOPPED', 'RETURNED']);
    }),
    t.test('after a Stop by the user the reason is plain, nothing is sent in vain, and the message follows on the next word', async (t) => {
      const { s, p, go, goal, runs } = await hub(t),
        id = go('the task');
      await until(() => p.requests.length === 1);
      await p.stop();
      await until(() => goal(id).state === 'BLOCKED');
      s.reply(id, 'go on with B', undefined, now);
      await until(() => goal(id).state === 'WAITING_SESSION');
      assert.match(goal(id).reason, /Stop was pressed in the Claude panel.*until the user sends something/);
      // From outside the user can only move the work, so the way out is named at once.
      assert.match(view(goal(id)).decide, /surface \w+ background/);
      // Without a text it asks for the same message again and changes nothing in it.
      s.reply(id, '', undefined, now);
      await until(() => goal(id).state === 'WAITING_SESSION' && !goal(id).owner);
      assert.deepEqual(runs(id), ['FAILED', 'REFUSED']);
      assert.equal(goal(id).turns, 1);
      s.tx(() => s.save({ ...goal(id), due: Date.now() + 60000 }));
      p.user('ok');
      await until(() => p.turn?.who === 'user');
      const free = Date.now();
      await p.answer('hello');
      await until(() => p.nexus().length === 2, 10000);
      t.diagnostic('from a free panel to the message in it: ' + (p.nexus()[1].at - free) + ' ms, next try was due in 60000 ms');
      assert.equal(p.nexus()[1].text.split('go on with B').length, 2);
      await p.answer('B done');
      await until(() => goal(id).state === 'COMPLETED');
      assert.equal(p.nexus().length, 2);
    }),
    t.test('a message waits for a turn the user typed, a cut-in stops it, what the user types later stays', async (t) => {
      const { s, p, go, goal } = await hub(t);
      p.user('my own question');
      const id = go('the task');
      await until(() => goal(id).state === 'WAITING_SESSION');
      assert.match(goal(id).reason, /busy with another turn/);
      assert.equal(p.turn.who, 'user');
      s.reply(id, 'do it now', undefined, now);
      await until(() => p.nexus().length === 1, 10000);
      assert.equal(p.turns[0].reason, 'aborted');
      assert.match(p.nexus()[0].text, /the task[\s\S]*do it now/);
      await p.answer('done');
      await until(() => goal(id).state === 'COMPLETED');

      p.user('second question');
      const two = go('another task');
      await until(() => goal(two).state === 'WAITING_SESSION');
      mailbox(s.home).interrupt(p.id, p.turn.at - 1);
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(p.turn?.text, 'second question');
      await p.answer('answered');
      await until(() => p.nexus().length === 2, 10000);
      assert.equal(p.turns.at(-2).reason, 'answer');
    }),
    t.test('a background agent of the session does not hold a message back', async (t) => {
      const { p, go, goal } = await hub(t);
      p.user('start agents');
      await until(() => p.turn);
      await p.agent(2);
      await p.answer('started');
      assert.equal(p.status, 'busy');
      const id = go('the task');
      await until(() => p.nexus().length === 1);
      assert.equal(goal(id).state, 'RUNNING');
    }),
    t.test('a cut-in before the window took the first message: both go out together, at once', async (t) => {
      const { s, p, go, runs } = await hub(t),
        file = join(mailbox(s.home).root, 'inbox');
      clearInterval(p.timer);
      const id = go('the task');
      await until(() => readdirSync(file).some((f) => f.endsWith('.json')));
      const asked = Date.now();
      s.reply(id, 'and use blue', undefined, now);
      await until(() => runs(id).length === 2, 10000);
      assert.ok(Date.now() - asked < 6000, String(Date.now() - asked));
      assert.equal(runs(id)[0], 'REFUSED');
      const [task] = readdirSync(file).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(file, f), 'utf8')));
      assert.match(task.text, /the task[\s\S]*and use blue/);
      assert.equal(p.turns.length, 0);
    }),
    t.test('a cut-in of one task never stops the turn of another one, two windows work side by side', async (t) => {
      const { s, list, go, goal } = await hub(t, 2),
        [a, b] = list,
        one = go('first', a),
        other = go('elsewhere', b);
      await until(() => a.requests.length === 1 && b.requests.length === 1);
      const two = go('second', a);
      await until(() => goal(two).state === 'WAITING_SESSION');
      s.reply(two, 'quick', undefined, now);
      await until(() => goal(two).state === 'WAITING_SESSION');
      assert.match(goal(two).reason, /another goal is using this Claude session/);
      assert.equal(a.turns.length, 1);
      await a.answer('one done');
      await until(() => a.nexus().length === 2, 10000);
      assert.match(a.nexus()[1].text, /second[\s\S]*quick/);
      assert.equal(goal(one).state, 'COMPLETED');
      assert.equal(b.turn.reason, undefined);
      assert.equal(goal(other).state, 'RUNNING');
    }),
    t.test('a message Claude Code holds behind another turn is not given up and not sent twice', async (t) => {
      const { s, p, path } = await hub(t),
        created = Date.now(),
        d = { key: randomUUID(), nonce: randomUUID(), attempt: 'a', agent: 'claude', session: p.id, cwd: path, created, expires: created + 700 },
        stages = [];
      // The user is quicker than the window's own look at the mailbox.
      p.user('mine');
      p.latched = false;
      const file = mailbox(s.home);
      file.send({ ...d, text: 'held' });
      await new Promise((r) => setTimeout(r, 100));
      renameSync(join(file.root, 'inbox', d.key + '.json'), join(file.root, 'claimed', d.key + '.json'));
      const out = { key: d.key, nonce: d.nonce, session: p.id, steps: 0 };
      writeFileSync(join(file.root, 'out', d.key + '.json'), JSON.stringify({ ...out, state: 'claimed' }));
      const result = claude.recover({ home: s.home, delivery: d, text: '', signal: new AbortController().signal, progress: (v) => stages.push(v) });
      await new Promise((r) => setTimeout(r, 2200));
      assert.match(stages.at(-1), /after the turn that runs now/);
      writeFileSync(join(file.root, 'out', d.key + '.json'), JSON.stringify({ ...out, state: 'done', reason: 'answer', answer: 'ok' }));
      assert.equal((await result).report, 'ok');
    }),
  ]);
});
