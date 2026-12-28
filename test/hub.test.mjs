import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { registry } from '../dist/bridge.js';
import * as claude from '../dist/claude.js';
import * as codex from '../dist/codex.js';
import { redact } from '../dist/common.js';
import { userEnv } from '../dist/provider.js';
import { choose } from '../dist/session.js';
import { related } from '../dist/store.js';
import { fixture, repo } from './fixture.mjs';
import { temp } from './temp.mjs';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const vmax = async (home, ...args) => {
  const { stdout } = await promisify(execFile)(process.execPath, ['--disable-warning=ExperimentalWarning', cli, ...args, '--home', home]).catch((e) => e);
  return JSON.parse(stdout);
};
const brief = (text, more = {}) => ({ text, to: 'codex', codex: {}, claude: {}, budget: {}, ...more });

test('the same request sent again is the same goal, another key or time is a new one', () => {
  const { s, project } = fixture();
  const a = s.send(project, brief('x'), {});
  assert.equal(s.send(project, brief('x'), {}).id, a.id);
  assert.ok(s.send(project, brief('x'), {}).duplicate);
  assert.notEqual(s.send(project, brief('y'), {}).id, a.id);
  const k = s.send(project, brief('x'), {}, 'again');
  assert.notEqual(k.id, a.id);
  assert.equal(s.send(project, brief('x'), {}, 'again').id, k.id);
  assert.throws(() => s.send(project, brief('z'), {}, 'again'), /another request/);
  s.stop(k.id, 'cancel');
  const old = s.goal(k.id);
  old.created -= 3600000;
  s.save(old);
  assert.notEqual(s.send(project, brief('x'), {}).id, k.id);
});
test('a project is only a folder: found from any path, no policy, workspace remembered', () => {
  const root = realpathSync.native(temp('ws')),
    ws = join(root, 'Dự án 2026'),
    nested = join(ws, 'repo'),
    { s } = fixture();
  repo(nested);
  mkdirSync(join(ws, 'data'));
  mkdirSync(join(nested, 'src'));
  const p = s.locate(ws);
  assert.deepEqual([p.repo, p.workspace], [nested, ws]);
  assert.equal(s.locate(nested).id, p.id);
  assert.equal(s.locate(nested).workspace, ws);
  assert.deepEqual(Object.keys(p).sort(), ['id', 'repo', 'workspace']);
  const mine = related(p);
  for (const dir of [ws, nested, join(ws, 'data'), join(nested, 'src'), root]) assert.ok(mine(dir), dir);
  assert.ok(!mine(join(root, 'other')));
  assert.equal(s.find(p.id).id, p.id);
  assert.throws(() => s.find('nothing'), /unknown project/);
  assert.throws(() => s.locate(nested, undefined, 'other'), /already project/);
  // A folder inside one repository that holds another one means the inner one.
  repo(root);
  assert.equal(s.locate(ws).id, p.id);
  assert.equal(s.locate(join(ws, 'data')).repo, root);
});
test('the session: given, last used, asked for when the user has several, else without a window', () => {
  const { s, project, path } = fixture(),
    p = s.project(project),
    before = registry.read,
    a = randomUUID();
  try {
    registry.read = () => [];
    assert.deepEqual(choose(s, p, 'claude', {}, () => true), {});
    registry.read = () => [{ sessionId: a, cwd: path, kind: 'interactive', name: 'mine', pid: 1 }];
    assert.equal(choose(s, p, 'claude', {}, () => true).candidates[0].session, a);
    assert.deepEqual(choose(s, p, 'claude', { session: 'background' }, () => true), {});
    assert.deepEqual(choose(s, p, 'claude', {}, () => false), {});
    s.bind(project, 'claude', { id: a, cwd: path });
    assert.equal(choose(s, p, 'claude', {}, () => true).session.id, a);
  } finally {
    registry.read = before;
  }
});
test('agents get the environment of the user without ways to paid billing', () => {
  const keep = { PATH: process.env.PATH, MY_TOOL: 'x', CLAUDE_CONFIG_DIR: 'C:/c', GIT_AUTHOR_NAME: 'me', HTTPS_PROXY: 'p' };
  const drop = { ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'u', OPENAI_API_KEY: 'k', CODEX_API_KEY: 'k', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDECODE: '1', ELECTRON_RUN_AS_NODE: '1' };
  const old = { ...process.env };
  Object.assign(process.env, keep, drop);
  try {
    const env = userEnv();
    for (const [k, v] of Object.entries(keep)) assert.equal(env[k] ?? env.Path, v, k);
    for (const k of Object.keys(drop)) assert.ok(!(k in env), k);
  } finally {
    for (const k of Object.keys({ ...keep, ...drop })) if (!(k in old)) delete process.env[k];
    Object.assign(process.env, old);
  }
});
test('Codex and Claude accounts: subscription only, waiting only when a window is used up', () => {
  const chatgpt = { account: { type: 'chatgpt', planType: 'team' } },
    soon = Math.round(Date.now() / 1000) + 3600;
  const limits = (percent, more = {}, top = {}) => ({ ordinaryUsageAllowed: true, rateLimits: { primary: { usedPercent: percent, windowDurationMins: 300, resetsAt: soon }, secondary: { usedPercent: 5, windowDurationMins: 10080, resetsAt: soon }, ...more }, ...top });
  assert.equal(codex.quota(chatgpt, limits(99)).state, 'READY');
  assert.equal(codex.quota(chatgpt, limits(100)).reset, soon * 1000);
  assert.equal(codex.quota(chatgpt, limits(1, {}, { ordinaryUsageAllowed: false })).state, 'WAITING_QUOTA');
  assert.equal(codex.quota(chatgpt, limits(1, { credits: { hasCredits: true } })).state, 'BLOCKED');
  assert.equal(codex.quota({ account: { type: 'apiKey' } }, null).state, 'BLOCKED');
  assert.ok(codex.quota(chatgpt, {}).unread);
  const login = { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'pro' };
  const use = (percent, extra = false) => ({ rate_limits: { limits: [{ kind: 'session', percent, resets_at: new Date(Date.now() + 3600000).toISOString() }], extra_usage: { is_enabled: extra } } });
  assert.equal(claude.quota(login, use(99)).state, 'READY');
  assert.equal(claude.quota(login, use(100)).state, 'WAITING_QUOTA');
  assert.match(claude.quota(login, use(1, true)).reason, /credits are on/);
  assert.equal(claude.quota({ ...login, authMethod: 'api_key' }, use(1)).state, 'BLOCKED');
  assert.ok(claude.quota(login, { rate_limits: { limits: [] } }).unread);
});
test('a running Codex turn read from outside is over only when no window holds it', async () => {
  let asked = 0;
  const window = (open) => async () => (asked++, open);
  assert.ok(await codex.turnOver({ completedAt: 1, status: 'completed' }, window(true)));
  assert.ok(!(await codex.turnOver({ status: 'interrupted' }, window(true))));
  assert.ok(await codex.turnOver({ status: 'interrupted' }, window(false)));
  assert.ok(!(await codex.turnOver({ status: 'inProgress' }, window(false))));
  assert.equal(asked, 2);
});
test('credentials stay out of the database, ordinary code is not touched', () => {
  const code = 'const token = "abcdefghijklmnopqrstuvwxyz"; password: string; secret = process.env.SECRET_VALUE_NAME';
  assert.equal(redact(code), code);
  const key = 'ghp_' + 'a'.repeat(36);
  assert.doesNotMatch(redact('x ' + key), /ghp_/);
  const { s, project, send } = fixture();
  assert.throws(() => s.send(project, brief('use ' + key), {}), /credential/);
  assert.throws(() => s.reply(send('x'), key), /credential/);
});
test('the command line: a folder is enough, answers are short, errors are plain', async () => {
  const { root, path } = fixture(),
    home = join(root, 'cli');
  writeFileSync(join(root, 'request.txt'), '\uFEFFLàm việc này');
  const [none, where, guide, bad, model] = await Promise.all([vmax(home + '3', 'surface', 'nothing', 'panel'), vmax(home + '4', 'surface', 'nothing', 'window'), vmax(home, 'guide'), vmax(home, 'goal', 'submit'), vmax(home + '2', 'send', path, '--to', 'claude+codex', '--text', 'x', '--model', 'y', '--session', 'background')]);
  assert.equal(guide.version, '0.8.1');
  assert.match(bad.error, /unknown command goal/);
  assert.match(none.error, /unknown goal nothing/);
  assert.match(where.error, /surface GOAL panel\|background/);
  assert.match(model.error, /--model claude=NAME/);
  assert.ok(JSON.stringify(guide).length < 4200, String(JSON.stringify(guide).length));
  for (const word of ['policy', 'checkout', 'protected', 'acceptance']) assert.ok(!JSON.stringify(guide).includes(word), word);
});
test('nothing in the Hub names a tool, folder or file it would forbid', () => {
  const found = spawnSync('git', ['grep', '-nEi', 'allowedTools|disallowed|--permission-mode|bypassPermissions|dangerously|approvalPolicy|sandboxPolicy|--sandbox|writableRoots|--strict-mcp-config', '--', 'src', 'bridge'], { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8' });
  // The account check runs without the user's servers, it does no work.
  assert.deepEqual(found.stdout.split('\n').filter((l) => l && !l.includes("'--no-session-persistence'")), []);
});
test('an open Codex window is never used with another model than the request names', () => {
  const row = { model: 'gpt-6-luna', effort: 'low' };
  assert.equal(codex.otherModel({}, row), undefined);
  assert.equal(codex.otherModel({ model: 'gpt-6-luna', effort: 'low' }, row), undefined);
  assert.equal(codex.otherModel({ model: 'x' }, undefined), undefined);
  assert.match(codex.otherModel({ model: 'gpt-6.2-sol' }, row), /uses gpt-6-luna low, the request names gpt-6.2-sol\. Change/);
  assert.match(codex.otherModel({ effort: 'high' }, row), /names high/);
});
