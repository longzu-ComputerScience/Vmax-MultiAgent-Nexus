import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import * as codex from '../dist/codex.js';
import { drive, fixture, ports, until } from './fixture.mjs';

// A session in an open VS Code window: what its app-server shows and the session file Codex writes.
function native(root) {
  const id = randomUUID(),
    dir = join(root, '.codex', 'sessions');
  process.env.USERPROFILE = process.env.HOME = root;
  mkdirSync(dir, { recursive: true });
  const path = join(dir, id + '.jsonl'),
    turns = [],
    sent = [],
    now = () => Math.floor(Date.now() / 1000);
  const log = (payload, type = 'event_msg') => appendFileSync(path, JSON.stringify({ timestamp: 'x', ordinal: 0, type, payload }) + '\n');
  const begin = (trigger, items = [], more = {}) => {
    const turn = { id: randomUUID(), status: 'interrupted', startedAt: now(), completedAt: null, items };
    log({ type: 'task_started', turn_attribution: { turn_id: turn.id, turn_trigger: trigger, parent_turn_id: null, ...more }, turn_id: turn.id });
    turns.push(turn);
    return turn;
  };
  const say = (turn, text) => turn.items.push({ type: 'agentMessage', text });
  const count = (n) => log({ type: 'token_count', info: { total_token_usage: { n: Math.random() }, last_token_usage: { input_tokens: n, cached_input_tokens: 0, output_tokens: 1, total_tokens: n + 1 } } });
  const abort = (turn) => {
    log({ type: 'turn_aborted', turn_id: turn.id, reason: 'interrupted' });
    turn.completedAt = now();
  };
  const complete = (turn, text) => {
    say(turn, text);
    count(100);
    log({ type: 'task_complete', turn_id: turn.id, last_agent_message: text });
    Object.assign(turn, { status: 'completed', completedAt: now() });
  };
  const call = async (method, p) => {
    if (method === 'thread/queue/add') {
      sent.push(p.input[0].text);
      return void begin('queue', [{ type: 'userMessage', clientId: p.clientUserMessageId }]);
    }
    if (method === 'thread/read') return { thread: { id, path } };
    if (method === 'thread/turns/list') return { data: structuredClone(turns.slice(-5).reverse()) };
    if (method === 'thread/queue/list') return { data: [] };
    if (method === 'thread/resume') throw Error('active writer');
    throw Error('unexpected ' + method);
  };
  const rpc = { call, close() {} };
  return { id, turns, sent, log, begin, say, count, abort, complete, rpc, open: async () => rpc };
}
// The logged goal: Claude plans with codex_return, Codex works in its window and is interrupted there.
async function broken() {
  const f = fixture(),
    window = native(f.root),
    session = { id: window.id, cwd: f.path, surface: 'panel' };
  const p = ports(['the plan\nVMAX: codex_return', 'checked\nVMAX: done'], {
    recover: (r) => codex.recover(r, window.open),
    settle: (_home, d) => codex.settle(d, window.open),
  });
  const attach = p.attach;
  p.attach = async (...a) => (a[1] === 'codex' ? { session, own: false, run: (r) => codex.runQueued(window.rpc, r), close() {} } : attach(...a));
  const id = f.send('the task', 'claude+codex', {}, { codex: session }),
    goal = () => f.s.goal(id);
  const first = drive(f.s, p);
  await until(() => window.turns.length && goal().reason === 'working');
  window.count(7);
  window.say(window.turns[0], 'I will read the protocol first');
  window.abort(window.turns[0]);
  await first;
  assert.equal(goal().state, 'BLOCKED');
  assert.match(goal().reason, /Codex turn interrupted\. If the user goes on with it in the Codex panel/);
  // What the window writes between the two turns says nothing yet.
  window.log({ type: 'thread_settings_applied', thread_settings: { effort: 'high' } });
  await drive(f.s, p);
  assert.equal(goal().state, 'BLOCKED');
  const runs = () => f.s.db.prepare("SELECT state,report,usage FROM runs WHERE goal=? AND provider='codex' ORDER BY rowid").all(id).map((r) => ({ ...r, usage: r.usage && JSON.parse(r.usage).input_tokens }));
  return { ...f, p, id, goal, window, runs };
}
const failed = { state: 'FAILED', report: 'I will read the protocol first', usage: 7 };
const handed = (t) => {
  assert.equal(t.goal().state, 'COMPLETED', t.goal().reason);
  assert.deepEqual(t.runs(), [failed, { state: 'RETURNED', report: 'the final report', usage: 100 }]);
  // One message to Codex, and Claude gets the final report once, never the half answer.
  assert.equal(t.window.sent.length, 1);
  assert.equal(t.p.calls.length, 2);
  assert.match(t.p.calls[1].text, /^Result from Codex:\nthe final report/);
};

test('an interrupted turn that goes on in the window is followed, its answer goes to Claude once', async () => {
  const t = await broken(),
    turn = t.window.begin('resume_interrupted_task'),
    follow = drive(t.s, t.p);
  assert.equal(t.goal().state, 'RUNNING');
  // Another look of the daemon starts nothing else.
  await drive(t.s, t.p);
  t.window.complete(turn, 'the final report');
  await follow;
  handed(t);
  await drive(t.s, t.p);
  handed(t);
});
test('it is interrupted once more and goes on again, and a lost runner finds the same turn', async () => {
  const t = await broken(),
    second = t.window.begin('resume_interrupted_task');
  t.window.abort(second);
  await drive(t.s, t.p);
  assert.equal(t.goal().state, 'BLOCKED');
  const third = t.window.begin('resume_interrupted_task');
  const { recover } = t.p;
  t.p.recover = async () => {
    t.s.tx(() => {
      const g = t.goal();
      Object.assign(g, { owner: null, pid: null });
      t.s.save(g);
    });
    throw Error('lost');
  };
  await drive(t.s, t.p);
  assert.equal(t.goal().delivery.key, third.id);
  t.p.recover = recover;
  t.window.complete(third, 'the final report');
  await drive(t.s, t.p);
  assert.equal(t.goal().state, 'COMPLETED', t.goal().reason);
  assert.deepEqual(t.runs().map((r) => r.state), ['FAILED', 'FAILED', 'RETURNED']);
  assert.equal(t.window.sent.length, 1);
  assert.equal(t.p.calls.length, 2);
});
test('any other turn after the interruption is not the task: nothing is taken from it, then or later', async () => {
  for (const [trigger, more] of [['composer'], ['queue'], [undefined], ['resume_interrupted_task', { parent_turn_id: randomUUID() }]]) {
    const t = await broken();
    t.window.complete(t.window.begin(trigger, [{ type: 'userMessage', clientId: 'mine' }], more), 'something else');
    await drive(t.s, t.p);
    t.window.complete(t.window.begin('resume_interrupted_task'), 'of the other turn');
    await drive(t.s, t.p);
    assert.equal(t.goal().state, 'BLOCKED');
    assert.equal(t.goal().broken, undefined);
    assert.deepEqual(t.runs(), [failed]);
    assert.equal(t.p.calls.length, 1);
  }
});
test('nobody goes on: the goal stays blocked, nothing starts by itself, resume works as before', async () => {
  const t = await broken();
  // A turn begun long after the interruption is not picked up on its own.
  const late = Date.now() + 31 * 60000;
  await drive(t.s, t.p, late);
  assert.equal(t.window.sent.length, 1);
  t.s.resume(t.id);
  const again = drive(t.s, t.p);
  await until(() => t.window.sent.length === 2);
  assert.match(t.window.sent[1], /^The previous attempt at this was interrupted/);
  assert.equal(t.goal().broken, undefined);
  await until(() => t.window.turns.length === 2);
  t.window.complete(t.window.turns[1], 'the final report');
  await again;
  assert.equal(t.goal().state, 'COMPLETED', t.goal().reason);
  assert.match(t.p.calls[1].text, /^Result from Codex:\nthe final report/);
});
test('resume after the window has already finished the task takes the answer and sends nothing', async () => {
  const t = await broken();
  t.window.complete(t.window.begin('resume_interrupted_task'), 'the final report');
  await drive(t.s, t.p, Date.now() + 31 * 60000);
  assert.equal(t.goal().state, 'BLOCKED');
  t.s.resume(t.id);
  await drive(t.s, t.p);
  handed(t);
});
test('what the user said to Nexus wins: cancel, pause and a reply before or during the turn that goes on', async () => {
  // Cancelled, or answered by hand as in the logged case, before the window goes on.
  const a = await broken();
  a.s.stop(a.id, 'cancel');
  a.window.complete(a.window.begin('resume_interrupted_task'), 'the final report');
  await drive(a.s, a.p);
  assert.equal(a.goal().state, 'CANCELLED');
  assert.equal(a.p.calls.length, 1);
  const b = await broken();
  b.window.complete(b.window.begin('resume_interrupted_task'), 'the final report');
  b.s.reply(b.id, 'Codex is done, here is its report', 'claude');
  await drive(b.s, b.p);
  await drive(b.s, b.p);
  assert.equal(b.goal().state, 'COMPLETED');
  assert.equal(b.p.calls.length, 2);
  assert.deepEqual(b.runs(), [failed]);
  // While it is followed: the native turn ends first, then the goal holds, without a hand-over.
  for (const [op, state] of [['cancel', 'CANCELLED'], ['pause', 'PAUSED']]) {
    const t = await broken(),
      turn = t.window.begin('resume_interrupted_task'),
      follow = drive(t.s, t.p);
    t.s.stop(t.id, op);
    await follow;
    await drive(t.s, t.p);
    assert.equal(t.goal().state, 'STOPPING');
    t.window.complete(turn, 'the final report');
    await drive(t.s, t.p, Date.now() + 100000);
    assert.equal(t.goal().state, state);
    assert.equal(t.p.calls.length, 1);
    assert.equal(t.window.sent.length, 1);
  }
});
test('another goal works in the session: the daemon goes on, and the interrupted one is followed after it', async () => {
  const t = await broken(),
    turn = t.window.begin('resume_interrupted_task');
  t.window.complete(turn, 'the final report');
  const other = t.send('else', 'codex', {}, { codex: { id: t.window.id, cwd: t.path } }),
    g = t.s.goal(other);
  Object.assign(g, { delivery: { key: 'k', session: t.window.id }, owner: 'x', pid: process.pid, heartbeat: Date.now() });
  t.s.save(g, { state: 'RUNNING', reason: 'working' });
  await drive(t.s, t.p);
  assert.equal(t.goal().state, 'BLOCKED');
  delete g.delivery;
  t.s.save(g, { state: 'COMPLETED', reason: 'done' });
  await drive(t.s, t.p);
  handed(t);
});
