import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'jsonc-parser';
import { temp } from './temp.mjs';
import { configure, mailbox, registry, windows } from '../dist/bridge.js';

function box(more = {}) {
  const home = realpathSync(temp('bridge')),
    hub = mailbox(home),
    created = Date.now(),
    key = randomUUID();
  const t = { key, session: randomUUID(), nonce: randomUUID(), agent: 'claude', attempt: 'a', cwd: home, created, expires: created + 35000, text: '[VMax ' + key + ']\nbrief', ...more };
  return { home, hub, t };
}
// The real module of the mod with the parts of the Mods API it uses.
async function session({ hub, t }, opts = {}) {
  const { register } = await import('../bridge/hooks/register.js?' + randomUUID());
  let tick,
    now = t.created + 1;
  const hooks = {},
    requests = [],
    aborts = [],
    commands = [],
    names = [];
  register((name, fn) => {
    names.push(name);
    hooks[name] = fn;
  });
  const path = (v) => join(hub.root, v.slice('C:/hub/bridge'.length)),
    next = async (e) => ({ passed: e });
  const $ = {
    env: { get: async () => 'C:/hub/bridge' },
    ui: { status() {} },
    clock: { now: async () => now, every: (_, fn) => (tick = fn) },
    fs: {
      stat: async (p) => {
        const st = lstatSync(path(p));
        return { isLink: st.isSymbolicLink(), realPath: p, kind: st.isDirectory() ? 'dir' : 'file', size: st.size };
      },
      read: async (p) => readFileSync(path(p), 'utf8'),
      write: async (p, v) => writeFileSync(path(p), v),
      exists: async (p) => existsSync(path(p)),
      rename: async (a, b) => renameSync(path(a), path(b)),
      list: async (p) => readdirSync(path(p)).map((name) => ({ name })),
    },
    session: { id: async () => opts.session ?? t.session, root: async () => t.cwd, model: async () => 'claude-opus-5-6', turns: async () => 0, usage: async () => ({ startedAt: t.created }) },
    command: { run: async ({ command }) => (commands.push(command), { text: '' }) },
    turn: { abort: async ({ turnId }) => aborts.push(turnId) },
    prompt: {
      submit: async ({ text }) => {
        if (opts.drop) return { drop: true };
        await hooks['turn.start']($, { text, turnId: 'turn' }, next);
        await hooks['turn.step']($, { turnId: 'turn', model: 'own', effort: 'own' }, async function* (e) {
          requests.push(e);
        }).next();
      },
    },
  };
  await hooks['session.start']($, {}, next);
  return {
    requests,
    aborts,
    commands,
    names,
    // The message is handed over without waiting for the turn, so it gets a moment here.
    tick: async () => {
      await tick();
      await new Promise(setImmediate);
    },
    other: () => hooks['turn.start']($, { text: 'typed by the user', turnId: 'theirs' }, next),
    late: () => (now = t.expires + 1),
    state: (status) => hooks['session.state']($, { status }, next),
    end: (turnId = 'turn') => hooks['turn.complete']($, { turnId, reason: 'answer', answer: 'the answer', usage: { input_tokens: 1, output_tokens: 1 } }, next),
  };
}
test('a message is delivered once, the session keeps its model and effort, the answer comes back', async () => {
  const b = box(),
    c = await session(b);
  b.hub.send(b.t);
  await c.tick();
  await c.tick();
  assert.deepEqual(c.requests, [{ turnId: 'turn', model: 'own', effort: 'own' }]);
  assert.equal(b.hub.receipt(b.t).state, 'started');
  await c.end('another turn');
  assert.equal(b.hub.receipt(b.t).state, 'started');
  await c.end();
  const r = b.hub.receipt(b.t);
  assert.deepEqual([r.state, r.answer, r.steps], ['done', 'the answer', 1]);
  assert.throws(() => b.hub.send(b.t), /duplicate/);
  b.hub.finish(b.t.key);
  await c.tick();
  assert.equal(c.requests.length, 1);
});
test('a model or effort named in the request applies to this work', async () => {
  const b = box({ model: 'claude-haiku-5-5', effort: 'low' }),
    c = await session(b);
  b.hub.send(b.t);
  await c.tick();
  assert.deepEqual([c.requests[0].model, c.requests[0].effort], ['claude-haiku-5-5', 'low']);
});
test('the mod never looks at tools or prompts of the user', async () => {
  const c = await session(box());
  assert.ok(!c.names.some((n) => /tool|permission/i.test(n)), c.names.join());
  assert.doesNotMatch(readFileSync(new URL('../bridge/hooks/register.js', import.meta.url), 'utf8'), /deny|block:|PreToolUse/);
});
test('busy sessions, other sessions and expired or cancelled messages take nothing', async () => {
  for (const [name, setup] of Object.entries({
    busy: async (b, c) => c.other(),
    waiting: async (b, c) => c.state('waiting'),
    late: async (b, c) => c.late(),
    cancelled: async (b) => writeFileSync(join(b.hub.root, 'cancel', b.t.key + '.json'), '{}'),
  })) {
    const b = box(),
      c = await session(b);
    b.hub.send(b.t);
    await setup(b, c);
    await c.tick();
    assert.equal(c.requests.length, 0, name);
  }
  const b = box(),
    other = await session(b, { session: randomUUID() });
  b.hub.send(b.t);
  await other.tick();
  assert.equal(other.requests.length, 0);
});
test('the message goes straight in: no command runs in the window before it', async () => {
  const b = box(),
    c = await session(b);
  b.hub.send(b.t);
  await c.tick();
  assert.equal(c.requests.length, 1);
  assert.deepEqual(c.commands, []);
  const other = box(),
    d = await session(other, { drop: true });
  other.hub.send(other.t);
  await d.tick();
  assert.equal(other.hub.receipt(other.t).state, 'refused');
});
test('cancel stops exactly this turn', async () => {
  const b = box(),
    c = await session(b);
  b.hub.send(b.t);
  await c.tick();
  b.hub.cancel(b.t.key);
  await c.tick();
  assert.deepEqual(c.aborts, ['turn']);
});
test('the end of a turn is reported also when it falls into a look at the mailbox', async () => {
  // The two overlap at every step a write takes.
  for (let steps = 0; steps < 14; steps++) {
    const b = box(),
      c = await session(b);
    b.hub.send(b.t);
    await c.tick();
    const look = c.tick().catch(() => {});
    for (let i = 0; i < steps; i++) await null;
    await c.end().catch(() => {});
    await look;
    assert.equal(b.hub.receipt(b.t).state, 'done', 'after ' + steps + ' steps');
    assert.equal(b.hub.live()[0].status, 'idle');
  }
});
test('a forged receipt and linked mailbox folders are refused', () => {
  const b = box();
  writeFileSync(join(b.hub.root, 'out', b.t.key + '.json'), JSON.stringify({ ...b.t, nonce: randomUUID(), state: 'done' }));
  assert.throws(() => b.hub.receipt(b.t), /identity/);
  const home = realpathSync(temp('link'));
  mkdirSync(join(home, 'bridge'));
  symlinkSync(realpathSync(temp('elsewhere')), join(home, 'bridge', 'inbox'), 'junction');
  assert.throws(() => mailbox(home), /unsafe/);
});
test('only windows with the current bridge are offered', async () => {
  const b = box();
  await session(b);
  const before = registry.read;
  try {
    registry.read = () => [{ sessionId: b.t.session, cwd: b.t.cwd, kind: 'interactive', name: 'mine', pid: 1 }];
    assert.equal(windows(b.home)[0].name, 'mine');
    const file = join(b.hub.root, 'live', b.t.session + '.json');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), version: 6 }));
    assert.equal(windows(b.home).length, 0);
  } finally {
    registry.read = before;
  }
});
test('VS Code settings: comments and other entries stay, install and remove repeat safely', () => {
  const home = realpathSync(temp('settings')),
    file = join(home, 'settings.json'),
    text = '{\n  // mine\n  "a": 1,\n  "claudeCode.environmentVariables": [{ "name": "X", "value": "1" }],\n}\n';
  writeFileSync(file, text);
  assert.ok(configure(home, file).changed);
  assert.ok(!configure(home, file).changed);
  const now = readFileSync(file, 'utf8');
  assert.match(now, /\/\/ mine/);
  assert.equal(parse(now)['claudeCode.environmentVariables'].length, 3);
  configure(home, file, true);
  assert.deepEqual(parse(readFileSync(file, 'utf8'))['claudeCode.environmentVariables'], [{ name: 'X', value: '1' }]);
  writeFileSync(file, '{ "claudeCode.environmentVariables": [{ "name": "VMAX_BRIDGE_DIR", "value": "C:/other" }] }');
  assert.throws(() => configure(home, file), /another bridge/);
});
