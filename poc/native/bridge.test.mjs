// Offline: a fake `$` stands in for Claude Code. Live proof is in evidence/native-sessions.json.
// Run: node --test poc/native/bridge.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bridge } from './claude-bridge.mjs';

let n = 0;
async function session(dir, { id = 's1', cwd = dir, turns = 1, mode = 'acceptEdits', plan = true, started = Date.now() } = {}) {
  // A query string gives each fake session its own module state, as separate processes have.
  const { register } = await import('./vmax-bridge/hooks/register.js?' + ++n);
  const hooks = {}, log = { turns: [], aborted: [], busy: false };
  register((name, fn) => { hooks[name] = fn; return { catch() {} }; });
  let tick;
  const $ = {
    env: { get: async () => dir }, ui: { status() {} },
    clock: { now: async () => Date.now(), every: (_, f) => { tick = f; } },
    fs: { read: async (p) => readFileSync(p, 'utf8'), write: async (p, t) => writeFileSync(p, t), exists: async (p) => existsSync(p),
      rename: async (a, b) => renameSync(a, b), list: async (p) => readdirSync(p).map((name) => ({ name })) },
    session: { id: async () => id, root: async () => cwd, model: async () => 'm', turns: async () => turns,
      usage: async () => ({ startedAt: started, rateLimits: plan ? [{ kind: 'five_hour' }] : [] }) },
    turn: { abort: async ({ turnId }) => log.aborted.push(turnId) },
    prompt: { submit: async ({ text }) => {
      if (log.stopped) return { drop: 'the session was stopped and nobody has sent input since' };
      await log.before?.();
      const r = await hooks['classic.UserPromptSubmit']($, { prompt: text, permission_mode: mode }, async () => ({}));
      if (r.block) return;
      log.turns.push(text);
      await hooks['turn.start']($, { text, turnId: 't' + log.turns.length }, async () => {});
    } },
  };
  await hooks['session.start']($, {}, async () => {});
  const end = (turnId, reason = 'answer') => hooks['turn.complete']($, { turnId, reason, answer: 'ok' }, async () => {});
  return { log, $, hooks, end, tick: () => tick(), state: (status) => hooks['session.state']($, { status }, () => {}) };
}
const setup = (t) => { const dir = mkdtempSync(join(tmpdir(), 'vmax-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return [dir, bridge(dir)]; };

test('a task reaches only its session and repository, once', async (t) => {
  const [dir, hub] = setup(t), a = await session(dir, { id: 'a' }), b = await session(dir, { id: 'b' });
  hub.send('g1', 'one', { session: 'a', cwd: dir });
  hub.send('g2', 'wrong repo', { session: 'b', cwd: join(dir, 'other') });
  await b.tick(); await a.tick(); await a.end('t1'); await a.tick();
  assert.deepEqual([a.log.turns, b.log.turns], [['one'], []]);
  assert.equal(hub.receipt('g1').state, 'done');
  assert.equal(hub.send('g1', 'again', { session: 'a', cwd: dir }).duplicate, true);
});
test('a busy session, an expired task and a cancelled task start nothing', async (t) => {
  const [dir, hub] = setup(t), s = await session(dir);
  s.state('busy'); hub.send('g1', 'x', { session: 's1', cwd: dir }); await s.tick();
  assert.equal(hub.cancel('g1', 's1'), 'removed');
  s.state('idle'); hub.send('g2', 'x', { session: 's1', cwd: dir, ttl: -1 }); await s.tick();
  assert.deepEqual(s.log.turns, []);
});
test('only a session started after the task may take a new-session task', async (t) => {
  const [dir, hub] = setup(t), old = await session(dir, { id: 'old', turns: 0, started: Date.now() - 1000 });
  hub.send('g1', 'x', { cwd: dir });
  const used = await session(dir, { id: 'used', turns: 3, started: Date.now() + 5 }), [f1, f2] = [await session(dir, { id: 'f1', turns: 0, started: Date.now() + 5 }), await session(dir, { id: 'f2', turns: 0, started: Date.now() + 5 })];
  for (const s of [old, used, f1, f2]) await s.tick();
  assert.deepEqual([old, used, f1, f2].map((s) => s.log.turns.length), [0, 0, 1, 0]);
});
test('a permission mode outside the task is refused before any turn', async (t) => {
  const [dir, hub] = setup(t), s = await session(dir, { mode: 'bypassPermissions' });
  hub.send('g1', 'x', { session: 's1', cwd: dir }); await s.tick();
  assert.deepEqual([s.log.turns, hub.receipt('g1').state], [[], 'refused']);
});
test('without plan windows the task waits unless the Hub checked the environment', async (t) => {
  const [dir, hub] = setup(t), s = await session(dir, { plan: false });
  hub.send('g1', 'x', { session: 's1', cwd: dir }); await s.tick();
  assert.deepEqual([s.log.turns, hub.receipt('g1')], [[], null]);
  hub.cancel('g1', 's1'); hub.send('g2', 'y', { session: 's1', cwd: dir, envChecked: true }); await s.tick();
  assert.deepEqual(s.log.turns, ['y']);
});
test('a user Stop holds the next task; a user turn is not taken for the Hub turn; Hub cancel aborts its own turn', async (t) => {
  const [dir, hub] = setup(t), s = await session(dir);
  s.log.stopped = true; hub.send('g1', 'x', { session: 's1', cwd: dir }); await s.tick();
  assert.equal(hub.receipt('g1').state, 'held');
  s.log.stopped = false;
  s.log.before = () => s.hooks['turn.start'](s.$, { text: 'typed by the user', turnId: 'user' }, async () => {});
  hub.send('g2', 'hub text', { session: 's1', cwd: dir }); await s.tick();
  assert.equal(hub.receipt('g2').turn, 't1');
  assert.equal(hub.cancel('g2', 's1'), 'requested'); await s.tick();
  assert.deepEqual(s.log.aborted, ['t1']);
});
