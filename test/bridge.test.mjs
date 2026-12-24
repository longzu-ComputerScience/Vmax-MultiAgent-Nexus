import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  realpathSync,
  lstatSync,
  existsSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  renameSync,
  symlinkSync,
  mkdirSync,
} from 'node:fs';
import { join } from 'node:path';
import { temp } from './temp.mjs';
import { parse } from 'jsonc-parser';
import { mailbox, configure } from '../dist/bridge.js';
import { isUiEvent } from '../dist/claude.js';
import { covers, planMatches, mayEdit } from '../bridge/hooks/register.js';

const usage =
  'You are currently using your subscription to power your Claude Code usage\nCurrent session: 44% used\nCurrent week (all models): 11% used';
function box() {
  const home = realpathSync(temp('bridge'));
  const cwd = join(home, 'repo');
  mkdirSync(cwd);
  const hub = mailbox(home);
  const session = randomUUID(),
    key = randomUUID(),
    nonce = randomUUID(),
    created = Date.now();
  return {
    home,
    hub,
    t: {
      key,
      session,
      nonce,
      cwd,
      created,
      expires: created + 35000,
      text: '[VMax ' + key + ']\nbrief',
      cap: 80,
      weekly: 11,
      fiveHour: 44,
      provider: 'claude',
      model: 'claude-sonnet-5-5',
      effort: 'medium',
      readOnly: true,
      web: false,
      write: [],
      protected: [],
    },
  };
}
async function fake({ hub, t }, opts = {}) {
  const { register } = await import('../bridge/hooks/register.js?' + randomUUID());
  let tick,
    now = t.created + 1;
  const hooks = {},
    requests = [],
    aborts = [];
  register((name, fn) => {
    hooks[name] = fn;
    return { catch() {} };
  });
  const path = (v) => join(hub.root, v.slice('C:/hub/bridge'.length));
  const next = async () => ({});
  const $ = {
    env: { get: async () => 'C:/hub/bridge' },
    ui: { status() {} },
    clock: {
      now: async () => now,
      every: (_, fn) => {
        tick = fn;
      },
    },
    fs: {
      stat: async (p) => {
        const st = lstatSync(path(p));
        return {
          isLink: st.isSymbolicLink(),
          realPath: p,
          kind: st.isDirectory() ? 'dir' : 'file',
          size: st.size,
        };
      },
      read: async (p) => readFileSync(path(p), 'utf8'),
      write: async (p, v) => writeFileSync(path(p), v),
      exists: async (p) => existsSync(path(p)),
      rename: async (a, b) => renameSync(path(a), path(b)),
      list: async (p) => readdirSync(path(p)).map((name) => ({ name })),
    },
    session: {
      id: async () => opts.session ?? t.session,
      root: async () => opts.cwd ?? t.cwd,
      model: async () => opts.model ?? t.model,
      turns: async () => 0,
      usage: async () => ({ startedAt: t.created }),
    },
    command: { run: async ({ command }) => ({ text: command === 'usage' ? (opts.billing ?? usage) : '' }) },
    turn: { abort: async ({ turnId }) => aborts.push(turnId) },
    prompt: {
      submit: async ({ text }) => {
        if (opts.stop) return { drop: true };
        if (opts.expire) now = t.expires + 1;
        const h = await hooks['classic.UserPromptSubmit'](
          $,
          { prompt: text, permission_mode: opts.mode ?? 'default' },
          next,
        );
        if (h.block) return;
        await hooks['turn.start']($, { text, turnId: 'turn' }, next);
        const it = hooks['turn.step']($, { turnId: 'turn' }, async function* (e) {
          requests.push(e);
          return {};
        });
        await it.next();
      },
    },
  };
  await hooks['session.start']($, {}, next);
  return {
    requests,
    aborts,
    tick,
    state: (status) => hooks['session.state']($, { status }, next),
    // Claude Code spreads the arguments beside the tool name and reads deny, not block.
    tool: (tool, input) => hooks['classic.PreToolUse']($, { tool, tool_use_id: 'x', ...input }, next),
    end: (turnId = 'turn') =>
      hooks['turn.complete']($, { turnId, reason: 'answer', answer: 'a'.repeat(4000) }, next),
  };
}
test('Claude UI invalidation is optional, not an auth or error signal', () => {
  const init = { type: 'system', subtype: 'init' },
    ui = { type: 'system', subtype: 'ui_invalidate' };
  for (const events of [[init], [ui, init]])
    assert.deepEqual(
      events.filter((e) => !isUiEvent(e)),
      [init],
    );
  assert.ok(!isUiEvent({ ...ui, error: true }) && !isUiEvent({ ...ui, subtype: 'unknown' }));
});
test('subscription wording, both quota windows and credits required before the first model step', () => {
  const { t } = box();
  assert.ok(planMatches(usage, t));
  for (const v of [
    usage.slice(65),
    usage.replace('44', '42'),
    usage.replace('44', '48'),
    usage.replace('11', '15'),
    usage + '\nUsage credits enabled',
    'API key',
    '',
  ])
    assert.ok(!planMatches(v, t));
  // Quota used by another session between the two reads is not a different account.
  assert.ok(planMatches(usage.replace('44', '46'), t));
  assert.ok(!planMatches(usage.replace('44', '46'), { ...t, cap: 45 }));
  assert.ok(!planMatches(usage, { ...t, cap: 40 }));
  const high = usage.replace('44', '91');
  assert.ok(planMatches(high, { ...t, fiveHour: 91, cap: 100 }));
  assert.ok(!planMatches(high + '\nUsage credits enabled', { ...t, fiveHour: 91, cap: 100 }));
  assert.ok(!planMatches(usage.replace('44', '100'), { ...t, fiveHour: 100, cap: 100 }));
});
test('real mod claims once for correct session and cwd, preserves the answer and model settings', async () => {
  const b = box(),
    { t, hub } = b;
  const other = await fake(b, { session: randomUUID() }),
    wrong = await fake(b, { cwd: join(t.cwd, 'elsewhere') }),
    s = await fake(b);
  hub.send(t);
  await other.tick();
  await wrong.tick();
  await s.tick();
  await s.tick();
  assert.deepEqual([other.requests, wrong.requests], [[], []]);
  assert.deepEqual(s.requests, [{ turnId: 'turn', effort: t.effort, model: t.model }]);
  // Project scope only. What a tool may do otherwise is up to the session's own permission mode.
  for (const tool of ['Write', 'Edit', 'NotebookEdit'])
    assert.match((await s.tool(tool, { [tool === 'NotebookEdit' ? 'notebook_path' : 'file_path']: join(t.cwd, 'elsewhere.txt') })).deny, /may not edit/);
  assert.match((await s.tool('WebFetch', { url: 'https://example.com' })).deny, /web research off/);
  for (const free of ['Bash', 'Read']) assert.deepEqual(await s.tool(free, { command: 'npm test', file_path: join(t.cwd, 'a') }), {});
  await s.end('typed');
  assert.equal(hub.receipt(t, t.cwd).state, 'started');
  await s.end();
  assert.equal(hub.receipt(t, t.cwd).answer.length, 4000);
  assert.throws(() => hub.receipt({ ...t, nonce: randomUUID() }, t.cwd), /identity/);
  hub.finish(t.key);
  assert.throws(() => hub.send(t), /duplicate/);
});
test('a brief without effort keeps the session setting', async () => {
  const b = box(),
    s = await fake(b, { model: 'claude-opus-5-5' });
  b.hub.send({ ...b.t, model: 'claude-opus-5-5', effort: null });
  await s.tick();
  assert.deepEqual(s.requests, [{ turnId: 'turn', model: 'claude-opus-5-5' }]);
});
test('the permission mode the user chose is kept, Full Access included', async () => {
  for (const mode of ['bypassPermissions', 'auto', 'plan', 'acceptEdits']) {
    const b = box(),
      s = await fake(b, { mode });
    b.hub.send(b.t);
    await s.tick();
    assert.equal(s.requests.length, 1, mode);
    assert.equal(b.hub.receipt(b.t, b.t.cwd).state, 'started');
  }
});
test('the task scope covers project files only: write paths, protected paths and research', () => {
  const task = { readOnly: false, write: [['src/**'], ['**']], protected: ['src/gen/**'] };
  const root = 'C:\\Work\\App';
  for (const [file, want] of [
    ['src/a.ts', true],
    ['C:/work/app/src/a.ts', true],
    ['docs/a.md', false],
    ['src/../docs/a.md', false],
    ['src/gen/a.ts', false],
    ['C:/work/app/../app/src/gen/a.ts', false],
    ['C:/Users/x/AppData/Local/Temp/try.js', true],
    ['../application/a.ts', true],
  ])
    assert.equal(mayEdit(file, root, task), want, file);
  assert.equal(mayEdit('src/a.ts', root, { ...task, readOnly: true }), false);
});
test('wrong model, unverified billing, stopped session or post-claim expiry cause zero model requests', async () => {
  for (const opts of [
    { model: 'wrong' },
    { billing: 'unavailable' },
    { stop: true },
    { expire: true },
  ]) {
    const b = box(),
      s = await fake(b, opts);
    b.hub.send(b.t);
    await s.tick();
    assert.equal(s.requests.length, 0);
  }
});
test('busy or cancelled before claim sends nothing, cancel active turn targets its owner', async () => {
  for (const busy of [true, false]) {
    const b = box(),
      s = await fake(b);
    b.hub.send(b.t);
    if (busy) await s.state('busy');
    await s.tick();
    b.hub.cancel(b.t.key);
    await s.state('idle');
    await s.tick();
    assert.deepEqual(s.aborts, busy ? [] : ['turn']);
    assert.equal(s.requests.length, Number(!busy));
  }
});
test('refuse path traversal, duplicate keys, TTL and a linked mailbox', () => {
  const { home, t, hub } = box();
  for (const patch of [
    { key: '../bad' },
    { session: '../bad' },
    { nonce: '../bad' },
    { expires: 1 },
    { expires: Date.now() + 80000 },
    { text: 'wrong' },
  ])
    assert.throws(() => hub.send({ ...t, ...patch }));
  hub.send(t);
  assert.throws(() => hub.send(t));
  const dir = join(home, 'other');
  mkdirSync(dir);
  symlinkSync(hub.root, join(dir, 'bridge'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => mailbox(dir), /unsafe/);
});
test('bridge setup is idempotent, preserves JSONC and unrelated settings, and removes just its variables', () => {
  const { home } = box(),
    file = join(home, 'settings.json');
  for (const input of [
    '{}',
    '{ // preserved\n"foo":42,"claudeCode.environmentVariables":[{"name":"KEEP","value":"yes"}],}',
  ]) {
    writeFileSync(file, input);
    assert.equal(configure(home, file).changed, true);
    assert.equal(configure(home, file).changed, false);
    configure(home, file, true);
    const text = readFileSync(file, 'utf8'),
      out = parse(text, [], { allowTrailingComma: true });
    assert.deepEqual(
      out['claudeCode.environmentVariables'],
      parse(input, [], { allowTrailingComma: true })['claudeCode.environmentVariables'] ?? [],
    );
    if (input.includes('foo')) {
      assert.equal(out.foo, 42);
      assert.match(text, /preserved/);
    }
  }
});
test('the panel scope check reads path patterns the same way as the Hub policy', () => {
  for (const [pattern, path, want] of [
    ['**', 'a/b.ts', true],
    ['src/**', 'src/a/b.ts', true],
    ['src/**', 'srcx/a.ts', false],
    ['src/*.ts', 'src/a.ts', true],
    ['src/*.ts', 'src/a/b.ts', false],
    ['**/*.test.*', 'app/x.test.ts', true],
    ['**/*.test.*', 'x.test.ts', true],
    ['**/*.test.*', 'app/x.ts', false],
    ['app/[id]/*.tsx', 'app/[id]/page.tsx', true],
    ['app/[id]/*.tsx', 'app/i/page.tsx', false],
  ])
    assert.equal(covers(pattern, path), want, pattern + ' ' + path);
});
