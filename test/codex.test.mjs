import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import * as codex from '../dist/codex.js';
import { drive, fixture, ports, until } from './fixture.mjs';

// The app-server of a session that an open VS Code window runs, as Nexus sees it from outside. `looks`
// says for each look at the queue what is there; the last one stays. Every look takes ten seconds.
const long = Array(5).fill('compacting');
function panel(looks) {
  const seen = { added: [], deleted: 0, looks: 0 };
  const old = { id: 'old', status: 'completed', startedAt: 1, completedAt: 2, items: [{ type: 'userMessage', clientId: 'other' }] };
  let key,
    from = 0;
  const now = () => looks[Math.min(seen.looks, looks.length - 1)];
  const turn = () => {
    const at = now(),
      done = at === 'done',
      own = { type: 'userMessage', clientId: key };
    if (at === 'queued' || at === 'gone') return [];
    from ||= Math.floor(Date.now() / 1000);
    // Until it is done a turn in a window looks interrupted from outside.
    const items = { compacting: [{ type: 'contextCompaction' }], stopped: [{ type: 'contextCompaction' }], working: [own], done: [own, { type: 'agentMessage', text: 'the real report' }] }[at];
    return [{ id: 'new', status: done ? 'completed' : 'interrupted', startedAt: from, completedAt: done || at === 'stopped' ? from + 60 : null, items }];
  };
  const call = async (method, p) => {
    if (method === 'thread/queue/add') return void seen.added.push((key = p.clientUserMessageId));
    if (method === 'thread/read') return { thread: { id: p.threadId } };
    if (method === 'thread/turns/list') {
      const data = [...turn(), old];
      if (now() !== 'queued') step();
      return { data };
    }
    if (method === 'thread/queue/list') {
      const data = now() === 'queued' ? [{ id: 'q', clientUserMessageId: key }] : [];
      if (data.length) step();
      return { data };
    }
    if (method === 'thread/queue/delete') return void seen.deleted++;
    if (method === 'thread/resume') throw Error('active writer');
    throw Error('unexpected ' + method);
  };
  const step = () => {
    seen.looks++;
    mock.timers.setTime(Date.now() + 10000);
  };
  const rpc = { call, close() {} };
  return { seen, rpc, open: async () => rpc, at: (...next) => void (looks.splice(0, looks.length, ...next), (seen.looks = 0)) };
}
// Claude hands the work to Codex in its window and gets the result back.
function relay(window, more = {}) {
  const f = fixture(),
    session = { id: '01a00000-0000-7000-8000-000000000001', cwd: f.path, surface: 'panel' };
  const p = ports(['the plan\nVMAX: codex_return', 'checked\nVMAX: done'], {
    recover: (r) => codex.recover(r, window.open),
    settle: (_home, d) => codex.settle(d, window.open),
    ...more,
  });
  const attach = p.attach;
  p.attach = async (...a) => (a[1] === 'codex' ? { session, own: false, run: (r) => codex.runQueued(window.rpc, r), close() {} } : attach(...a));
  const id = f.send('the task', 'claude+codex', {}, { codex: session });
  const runs = () => f.s.db.prepare("SELECT state,report FROM runs WHERE goal=? AND provider='codex'").all(id).map((r) => ({ ...r }));
  return { ...f, p, id, runs, goal: () => f.s.goal(id) };
}
const clock = () => mock.timers.enable({ apis: ['Date'], now: Date.now() });
afterEach(() => mock.timers.reset());
const forwarded = (t, window) => {
  assert.equal(t.goal().state, 'COMPLETED', t.goal().reason);
  assert.deepEqual(t.runs(), [{ state: 'RETURNED', report: 'the real report' }]);
  assert.equal(window.seen.added.length, 1);
  assert.equal(t.p.calls.length, 2);
  assert.match(t.p.calls[1].text, /Result from Codex:\nthe real report/);
};

test('a turn that compacts the history first shows its message late: it is followed, and its report goes on once', async () => {
  clock();
  const window = panel(['queued', ...long, 'working', 'done']),
    t = relay(window);
  await drive(t.s, t.p);
  forwarded(t, window);
  const states = t.s.db.prepare("SELECT data FROM events WHERE goal=? AND kind='state'").all(t.id).map((e) => JSON.parse(e.data));
  assert.ok(states.some((e) => e.reason === 'Codex is preparing the turn'));
  assert.ok(!states.some((e) => ['STOPPING', 'BLOCKED'].includes(e.state)));
});
test('a runner lost while the history is compacted: the next one follows the same turn, nothing is sent again', async () => {
  clock();
  const window = panel([...long, 'working', 'done']),
    t = relay(window);
  const attach = t.p.attach;
  // The first runner is gone right after the message was handed over.
  t.p.attach = async (...a) => {
    const at = await attach(...a);
    if (a[1] !== 'codex') return at;
    return { ...at, run: async (r) => {
      await window.rpc.call('thread/queue/add', { clientUserMessageId: r.delivery.key });
      t.s.tx(() => {
        const g = t.goal();
        Object.assign(g, { owner: null, pid: null });
        t.s.save(g);
      });
      throw Error('lost');
    } };
  };
  await drive(t.s, t.p);
  assert.equal(t.goal().state, 'RUNNING');
  await drive(t.s, t.p);
  forwarded(t, window);
});
test('Nexus loses sight of a turn that then completes: its report is taken, not dropped', async () => {
  clock();
  const window = panel(['working']),
    t = relay(window);
  const call = window.rpc.call;
  window.rpc.call = async (...a) => {
    if (a[0] === 'thread/turns/list' && window.seen.looks === 1) {
      window.seen.looks++;
      throw Error('timeout');
    }
    return call(...a);
  };
  await drive(t.s, t.p);
  assert.equal(t.goal().state, 'STOPPING');
  await drive(t.s, t.p, Date.now() + 100000);
  assert.match(t.goal().reason, /still working/);
  window.at('done');
  await drive(t.s, t.p, Date.now() + 100000);
  await drive(t.s, t.p, Date.now() + 100000);
  forwarded(t, window);
});
test('a message that is really gone from the queue, or whose turn was stopped before it was read, ends the wait', async () => {
  for (const looks of [['queued', 'gone'], ['queued', 'compacting', 'stopped']]) {
    clock();
    const window = panel(looks),
      t = relay(window);
    await drive(t.s, t.p);
    assert.equal(t.goal().state, 'STOPPING');
    assert.match(t.goal().reason, /no longer in the Codex queue and no turn with it began/);
    mock.timers.setTime(Date.now() + 320000);
    await drive(t.s, t.p, Date.now() + 100000);
    assert.equal(t.goal().state, 'BLOCKED');
    assert.deepEqual(t.runs(), [{ state: 'REFUSED', report: null }]);
    assert.equal(window.seen.added.length, 1);
    mock.timers.reset();
  }
});
test('pause and cancel during the compaction stay what the user said, also when the turn completes', async () => {
  for (const [op, state] of [['pause', 'PAUSED'], ['cancel', 'CANCELLED']]) {
    clock();
    const window = panel(['queued', 'compacting']),
      t = relay(window),
      first = drive(t.s, t.p);
    await until(() => t.goal().reason === 'Codex is preparing the turn');
    t.s.stop(t.id, op);
    await first;
    // Longer than the queue would keep it: the turn still runs, so nothing says that it was removed.
    mock.timers.setTime(Date.now() + 320000);
    await drive(t.s, t.p, Date.now() + 100000);
    assert.match(t.goal().reason, /still working/);
    window.at('done');
    await drive(t.s, t.p, Date.now() + 100000);
    assert.equal(t.goal().state, state);
    assert.equal(t.runs()[0].state, 'STOPPED');
    assert.equal(t.p.calls.length, 1);
    assert.equal(window.seen.added.length, 1);
    mock.timers.reset();
  }
});
