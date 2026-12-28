import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { temp } from './temp.mjs';
import { Store } from '../dist/store.js';
import { run } from '../dist/runner.js';
import { tick } from '../dist/daemon.js';

export const ready = { state: 'READY', reason: 'simulated', at: 0 };
export function repo(dir) {
  mkdirSync(dir, { recursive: true });
  const git = (...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@localhost', '-c', 'core.autocrlf=false', ...args], { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.txt'), 'base');
  git('add', '.');
  git('commit', '-qm', 'base');
  return git;
}
export function fixture() {
  const root = realpathSync.native(temp('hub')),
    path = join(root, 'repo'),
    git = repo(path),
    s = new Store(join(root, 'home'));
  const project = s.locate(path).id;
  const send = (text, to = 'codex', more = {}, sessions = {}, key = randomUUID()) =>
    s.send(project, { text, to, codex: {}, claude: {}, budget: {}, ...more }, sessions, key).id;
  return { root, path, git, s, project, send };
}
// Providers for the runner without a process. `answers` are what the agents say, in order.
export function ports(answers = [], more = {}) {
  const calls = [];
  const say = async (r, agent, session, own) => {
    calls.push({ agent, session: session.id, cwd: session.cwd, text: r.text, model: r.model, effort: r.effort, own });
    const next = answers.shift();
    const v = typeof next === 'function' ? await next(r, session) : next;
    if (v === undefined) throw Error('unexpected turn of ' + agent);
    return typeof v === 'string' ? { report: v, usage: { input_tokens: 10, cached_input_tokens: 4, output_tokens: 3 } } : v;
  };
  return {
    calls,
    gate: async () => ready,
    attach: async (_home, agent, session, start) => {
      const at = session ?? { id: randomUUID(), cwd: start.cwd, background: true },
        own = !session || session.surface === 'background';
      return { session: at, own, run: (r) => say(r, agent, at, own), close() {} };
    },
    recover: async () => 'lost',
    settle: async () => ({ ended: true, reason: 'stopped' }),
    create: async (_s, _p, _agent, _c, cwd) => ({ id: randomUUID(), cwd }),
    show: async () => {},
    ...more,
  };
}
// One pass of the daemon with the runners in this process.
export async function drive(s, p, now) {
  const jobs = [];
  tick(s, (id, owner) => jobs.push(run(s, id, owner, p)), now);
  await Promise.all(jobs);
}
// Counts its looks and not the clock: the git calls of other tests block this process for seconds on a busy computer.
export const until = async (fn, ms = 8000) => {
  for (let left = ms / 20; left > 0; left--, await new Promise((r) => setTimeout(r, 20))) if (await fn()) return;
  throw Error('timeout');
};
