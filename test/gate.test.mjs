import test from 'node:test';
import assert from 'node:assert/strict';
import { quota, cleanEnv, codexArgs, weighted, account, readable, scratch } from '../dist/adapters.js';
import { checkRate, decideClaude, profile } from '../dist/claude.js';
import { rewrite } from '../dist/claude-shell.js';
import { failures } from '../dist/checks.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { temp } from './temp.mjs';
test('billing: missing auth, extra credits, unknown windows, overage, provider overrides', () => {
  const a = { account: { type: 'chatgpt', planType: 'team' } };
  const window = { usedPercent: 2, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 3600 };
  const r = {
    planType: 'team',
    primary: window,
    secondary: { ...window, windowDurationMins: 10080 },
    rateLimitReachedType: null,
    spendControlReached: false,
    credits: { hasCredits: false, unlimited: false, balance: null },
  };
  const check = (change, account = a, cap = 100) =>
    quota(account, { ordinaryUsageAllowed: true, rateLimits: { ...r, ...change } }, cap).state;
  assert.equal(check({}), 'READY');
  assert.equal(check({ credits: { ...r.credits, balance: '0' } }), 'READY');
  assert.equal(check({ credits: { ...r.credits, balance: '1' } }), 'BLOCKED');
  assert.equal(check({}, { account: { type: 'apiKey' } }), 'BLOCKED');
  for (const change of [
    { credits: null },
    { credits: { ...r.credits, hasCredits: true } },
    { secondary: undefined },
    { planType: 'unknown' },
  ])
    assert.equal(check(change), 'BLOCKED');
  // No percentage limit of the Hub: only a used up window waits, or a limit the user set.
  for (const usedPercent of [80, 91, 99]) assert.equal(check({ primary: { ...window, usedPercent } }), 'READY');
  assert.equal(check({ primary: { ...window, usedPercent: 100 } }), 'WAITING_QUOTA');
  assert.equal(check({ primary: { ...window, usedPercent: 91 }, credits: { ...r.credits, hasCredits: true } }), 'BLOCKED');
  assert.equal(check({ primary: { ...window, usedPercent: 60 } }, a, 60), 'WAITING_QUOTA');
  process.env.ANTHROPIC_API_KEY = 'dummy';
  process.env.OPENAI_BASE_URL = 'dummy';
  process.env.VMAX_CODEX_PATH = 'dummy';
  for (const key of ['ANTHROPIC_API_KEY', 'OPENAI_BASE_URL', 'VMAX_CODEX_PATH', 'NODE_OPTIONS'])
    assert.equal(cleanEnv()[key], undefined);
  assert.throws(() => checkRate({ overageEnabled: true }));
  assert.equal(check({ primary: { ...window, resetsAt: 10 } }), 'BLOCKED');
  const args = codexArgs({
    step: { role: 'implement', model: 'gpt-6.2-sol', effort: 'high' },
    tree: 'test',
    mode: 'new',
  });
  assert.ok(args.includes('--ignore-user-config') && args.includes('workspace-write'));
  assert.ok(!args.includes('--ephemeral') && !args.includes('shell_tool'));
});
const sid = 'f71fd7fd-b14b-4e5f-8227-62142593ce13';
const start = {
  type: 'system',
  subtype: 'init',
  session_id: sid,
  apiKeySource: 'none',
  model: 'claude-sonnet-5-5',
  tools: ['Read'],
  mcp_servers: [],
};
const login = { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'pro' };
const end = {
  type: 'result',
  subtype: 'success',
  is_error: false,
  session_id: sid,
  duration_api_ms: 0,
  usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
};
const rows = ['session', 'weekly_all'].map((kind, i) => ({
  kind,
  group: i ? 'weekly' : 'session',
  percent: 4,
  is_active: true,
  resets_at: new Date(Date.now() + (i + 1) * 3600000).toISOString(),
}));
const decide = ({
  init = start,
  auth = login,
  limits = rows,
  extra = { is_enabled: false },
  result = end,
  error = '',
  cap = 70,
} = {}) => decideClaude(auth, init, { rate_limits: { limits, extra_usage: extra } }, result, error, cap);
test('Claude gate requires matching subscription and zero API usage, no MCP, shell only through the sandbox hook', () => {
  assert.equal(decide().state, 'READY');
  const tree = temp('profile');
  const value = (p, name) => p.args[p.args.indexOf(name) + 1];
  const p = profile({ role: 'implement', model: start.model, effort: 'medium' }, true, tree);
  assert.ok(p.args.includes('--strict-mcp-config'));
  assert.equal(value(p, '--setting-sources'), 'project');
  assert.ok(p.tools.includes('Bash') && p.tools.includes('WebSearch'));
  const allowed = value(p, '--allowedTools');
  assert.ok(allowed.includes('Read(./**)') && allowed.includes('Edit(./**)'));
  // Previews rendered by the sandboxed shell go to one folder that Claude can also open.
  const previews = '~/' + scratch(tree).slice(homedir().length + 1).replaceAll('\\', '/') + '/**';
  for (const t of ['Read', 'Edit', 'Write']) assert.ok(allowed.split(',').includes(t + '(' + previews + ')'), t);
  assert.ok(!allowed.split(',').some((r) => /^(Read|Write|Edit)\(~\/AppData\/Local\/Temp\/\*\*\)$/.test(r)));
  // Never pre-approved. If the hook is missing the call is denied, not run on the host.
  assert.doesNotMatch(allowed, /Bash/);
  const hook = JSON.parse(value(p, '--settings')).hooks.PreToolUse[0];
  assert.equal(hook.matcher, 'Bash');
  const spec = hook.hooks[0].command.split(' ').at(-1);
  const out = rewrite({ tool_name: 'Bash', tool_input: { command: 'echo "$HOME" && rm x', timeout: 5, run_in_background: true } }, spec);
  const { updatedInput: input, permissionDecision } = out.hookSpecificOutput;
  assert.equal(permissionDecision, 'allow');
  assert.ok(!input.run_in_background && input.timeout === 5 && !input.command.includes('rm x'));
  assert.equal(Buffer.from(input.command.split(' ').at(-1), 'base64url').toString(), 'echo "$HOME" && rm x');
  assert.equal(JSON.parse(Buffer.from(spec, 'base64url')).readOnly, false);
  const review = profile({ role: 'review', model: start.model, effort: 'medium' }, false, tree);
  const readonly = JSON.parse(value(review, '--settings')).hooks.PreToolUse[0].hooks[0].command.split(' ').at(-1);
  assert.equal(JSON.parse(Buffer.from(readonly, 'base64url')).readOnly, true);
  assert.ok(!review.tools.includes('Edit'));
  const reviewAllowed = value(review, '--allowedTools').split(',');
  assert.ok(reviewAllowed.includes('Read(' + previews + ')') && !reviewAllowed.includes('Write(' + previews + ')'));
  // Project settings could add Bash rules, hooks or another endpoint.
  mkdirSync(join(tree, '.claude'));
  writeFileSync(join(tree, '.claude', 'settings.json'), '{"permissions":{"allow":["Bash"]}}');
  assert.equal(value(profile({ role: 'research', model: start.model, effort: 'low' }, false, tree), '--setting-sources'), '');
  for (const opt of [
    { error: 'exit 1' },
    { error: 'timeout' },
    { auth: { ...login, subscriptionType: null } },
    { auth: null },
    { result: null },
    { result: { ...end, duration_api_ms: 1 } },
    { result: { ...end, usage: {} } },
    { init: { ...start, mcp_servers: [{}] } },
  ])
    assert.equal(decide(opt).state, 'BLOCKED');
});
test('Claude usage credits on, missing, invalid or unknown block', () => {
  for (const extra of [{ is_enabled: true }, {}, null, { is_enabled: 'false' }])
    assert.equal(decide({ extra }).state, 'BLOCKED');
});
test('Claude unexpected key or overage blocks', () => {
  for (const apiKeySource of ['user', 'apiKeyHelper', 'ANTHROPIC_API_KEY', undefined])
    assert.equal(decide({ init: { ...start, apiKeySource } }).state, 'BLOCKED');
  for (const i of [
    {},
    { isUsingOverage: true },
    { isUsingOverage: false, status: 'allowed', overageStatus: 'allowed' },
  ])
    assert.throws(() => checkRate(i));
});
test('Claude malformed windows and resets block, unused inactive window may have a null reset', () => {
  for (const limits of [
    [],
    rows.slice(1),
    [...rows, ...rows],
    null,
    ...[
      { percent: NaN },
      { percent: 101 },
      { percent: -1 },
      { percent: '7' },
      { resets_at: null },
      { resets_at: 'invalid' },
      { resets_at: new Date(0).toISOString() },
      { kind: 'wrong' },
    ].map((m) => [{ ...rows[0], ...m }, rows[1]]),
  ])
    assert.equal(decide({ limits }).state, 'BLOCKED');
  assert.equal(
    decide({ limits: [{ ...rows[0], is_active: false, resets_at: null, percent: 0 }, rows[1]] }).state,
    'READY',
  );
});
test('Claude quota uses latest reset across high windows', () => {
  const v = decide({ limits: rows.map((w) => ({ ...w, percent: 70 })) });
  assert.equal(v.state, 'WAITING_QUOTA');
  assert.equal(v.reset, Date.parse(rows[1].resets_at));
  const at = (percent, more = {}) => decide({ limits: rows.map((w) => ({ ...w, percent })), cap: 100, ...more }).state;
  assert.deepEqual([at(80), at(91), at(99), at(100)], ['READY', 'READY', 'READY', 'WAITING_QUOTA']);
  assert.equal(at(91, { extra: { is_enabled: true } }), 'BLOCKED');
});
test('model rates, unknown and non-monotone session counters', () => {
  const u = { input_tokens: 200, cached_input_tokens: 100, output_tokens: 10, reasoning_output_tokens: 4 };
  assert.equal(weighted('gpt-6.2-sol', u), 155);
  assert.equal(weighted('gpt-6-luna', u), 160);
  assert.equal(weighted('claude-sonnet-5-5', u), null);
  assert.equal(weighted('gpt-6.2-sol', null), null);
  assert.equal(account(null, u), null);
  assert.equal(account(u, { ...u, output_tokens: 50 }), null);
  assert.deepEqual(account({ ...u, input_tokens: 500, output_tokens: 30, cached_input_tokens: 150 }, u), {
    input_tokens: 300,
    output_tokens: 20,
    cached_input_tokens: 50,
    reasoning_output_tokens: 0,
  });
});
test('repair feedback keeps the assertion, drops noise, host paths and the repeated brief', async () => {
  const { verifyNative } = await import('../dist/checks.js');
  const { verified, initial, prompt } = await import('../dist/workflow.js');
  const { parseBrief } = await import('../dist/contracts.js');
  const { authorize } = await import('../dist/policy.js');
  const b = parseBrief({
    objective: 'change the example',
    acceptance: { commands: ['run'] },
    files: ['sample.py'],
    place: 'worktree',
  });
  const rights = authorize(
    {},
    { native: true, write: ['sample.py'], checks: { run: { argv: ['python', '-m', 'pytest'] } } },
    b,
  );
  const p = initial(rights, 'case');
  p.sessions[0] = { id: sid };
  const v = await verifyNative(
    'fixture-dir',
    rights,
    'candidate',
    'scope',
    new AbortController().signal,
    async () => ({
      exit: 1,
      stdout: '',
      stderr:
        '✔ passing case (1ms)\n✖ failing case\n  AssertionError: expected 5\n  + actual - expected\n  + 4\n  - 5\n      at run (node:internal/test:1)\n  File "fixture-dir/sample.py"\nTypeError: invalid input',
    }),
  );
  verified(b, p, v);
  const followup = prompt(b, p);
  assert.match(followup, /TypeError/);
  assert.match(followup, /expected 5[\s\S]*\+ 4[\s\S]*- 5/);
  assert.ok(followup.length < 2000);
  assert.doesNotMatch(followup, /passing case|node:internal|fixture-dir|change the example/);
  assert.ok(failures('x'.repeat(50000)).length < 4100);
});
test('trusted numeric checks use their configured directions and reject missing or nonnumeric observations', async () => {
  const { verifyNative } = await import('../dist/checks.js');
  const r = {
    tools: [],
    commands: [
      { id: 'test', argv: ['python'], metric: { key: 'accuracy', direction: 'maximize', target: 0.9 } },
      { id: 'bench', argv: ['node'], metric: { key: 'latency', direction: 'minimize', target: 10 } },
    ],
  };
  const verify = (value) =>
    verifyNative('root', r, 'candidate', 'scope', new AbortController().signal, async () => ({
      exit: 0,
      stdout: JSON.stringify(value),
      stderr: '',
    }));
  assert.equal((await verify({ accuracy: 0.91, latency: 9 })).passed, true);
  assert.equal((await verify({ accuracy: 0.9, latency: 11 })).passed, false);
  assert.equal((await verify({ accuracy: 0.8, latency: 8 })).passed, false);
  await assert.rejects(verify({ accuracy: 1 }), /invalid metric/);
  await assert.rejects(verify({ accuracy: '1', latency: 1 }), /invalid metric/);
});
test('provider stream rejects malformed events, bad exits and timeout', async () => {
  const { stream } = await import('../dist/adapters.js');
  const run = (code, ms = 5000) =>
    stream(
      process.execPath,
      ['-e', code],
      cleanEnv(),
      process.cwd(),
      '',
      new AbortController().signal,
      ms,
      () => {},
    );
  assert.match(await run('console.log("not an event")'), /invalid/);
  assert.match(await run('process.exit(4)'), /exit 4/);
  assert.match(await run('setTimeout(()=>{},30000)', 200), /timeout/);
});
test('an unreadable account check is read again, then blocks, and stops at once when cancelled', async () => {
  const live = new AbortController().signal;
  let n = 0;
  const flaky = (bad) => async () => {
    if (++n <= bad) throw Error('timeout');
    return { state: 'BLOCKED', reason: 'credits' };
  };
  assert.equal((await readable(flaky(2), live, [1, 1])).reason, 'credits');
  assert.equal(n, 3);
  n = 0;
  await assert.rejects(readable(flaky(9), live, [1, 1]), /timeout/);
  assert.equal(n, 3);
  n = 0;
  const stop = new AbortController();
  const pending = readable(flaky(9), stop.signal, [60000]);
  setTimeout(() => stop.abort(), 20);
  await assert.rejects(pending);
  assert.equal(n, 1);
});
test('headless Claude is told where its previews go, a panel gets no sandbox note', async () => {
  const { initial, prompt } = await import('../dist/workflow.js');
  const { parseBrief } = await import('../dist/contracts.js');
  const { authorize } = await import('../dist/policy.js');
  const b = parseBrief({ objective: 'make the deck', runtime: 'claude', acceptance: { commands: ['run'] }, files: ['deck.html'], place: 'worktree' });
  const rights = authorize({}, { native: true, write: ['deck.html'], checks: { run: { argv: ['node', 'check.mjs'] } } }, b);
  const tree = join(tmpdir(), 'vmax-tree-for-prompt');
  const headless = prompt(b, initial(rights, 'case'), false, tree);
  assert.ok(headless.includes(scratch(tree)));
  assert.match(headless, /^make the deck\n/);
  const panel = prompt(b, initial(rights, 'case'), true, tree);
  assert.ok(!panel.includes(scratch(tree)) && !panel.includes('sandbox'));
  assert.notEqual(scratch(tree), scratch(tree + '2'));
  assert.equal(scratch(tree), scratch(tree.toUpperCase()));
});
test('headless Claude gets the user skills through link-only plugins, a plugin with anything else is dropped', async () => {
  const { skillPlugins } = await import('../dist/claude.js');
  const { existsSync, realpathSync } = await import('node:fs');
  const roots = [join(homedir(), '.claude', 'skills'), join(homedir(), '.agents', 'skills')].filter((r) => existsSync(r));
  const base = temp('plugins');
  const dirs = skillPlugins(base);
  assert.equal(dirs.length, roots.length);
  for (const dir of dirs) assert.ok(roots.includes(realpathSync(join(dir, 'skills'))));
  if (!dirs.length) return;
  // A hooks folder next to the link could run commands outside the sandbox.
  mkdirSync(join(dirs[0], 'hooks'));
  assert.ok(!skillPlugins(base).includes(dirs[0]));
});
