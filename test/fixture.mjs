import { execFileSync } from 'node:child_process';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { temp } from './temp.mjs';
import { randomUUID } from 'node:crypto';
import { Store } from '../dist/store.js';
import { verifyNative } from '../dist/checks.js';
import { run } from '../dist/runner.js';
import { tick } from '../dist/daemon.js';

export const policy = {
  native: true,
  write: ['answer.txt', 'double.js'],
  checks: { match: { argv: ['node', '-v'] } },
};
export const direct = {
  objective: 'Replace answer.txt with exactly the text verified, without a newline.',
  files: ['answer.txt'],
  // The tests of the isolated mode. Direct work has its own file, checkout.test.mjs.
  place: 'worktree',
  acceptance: { commands: ['match'] },
};
export const research = { objective: 'What is in example.txt?', route: 'research' };
export function fixture(root = temp('test'), granted = policy) {
  const repo = join(root, 'repo'),
    home = join(root, 'hub');
  mkdirSync(repo, { recursive: true });
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'core.hooksPath=NUL',
        '-c',
        'commit.gpgSign=false',
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@localhost',
        ...args,
      ],
      { cwd: repo, encoding: 'utf8', stdio: 'pipe' },
    ).trim();
  git('init', '-q');
  writeFileSync(join(repo, 'example.txt'), 'public reference text');
  writeFileSync(join(repo, 'answer.txt'), 'baseline');
  writeFileSync(join(repo, 'double.js'), 'x => x');
  git('add', '.');
  git('commit', '-qm', 'fixture');
  writeFileSync(join(repo, 'example.txt'), 'dirty operator text');
  for (const [key, value] of Object.entries({ policy, direct, research }))
    writeFileSync(join(root, key + '.json'), JSON.stringify(value));
  const s = new Store(home);
  s.register('scratch', repo, granted);
  const submit = (b = direct, key = randomUUID()) => s.submit('scratch', key, b).id;
  return { root, repo, home, s, git, submit };
}

export const claim = (content = 'verified') => ({ content, status: 'done', report: 'completed' });
export function fake(fn) {
  return async (r, audit, dispatch, record) => {
    audit({ state: 'READY', reason: 'simulation', at: Date.now() });
    dispatch();
    const { content, ...out } = await fn(r.step.role, r.prompt, r.signal, r);
    if (content !== undefined) writeFileSync(join(r.tree, 'answer.txt'), content);
    const usage = { input_tokens: 14, cached_input_tokens: 3, output_tokens: 5 };
    const total = { ...usage };
    if (r.parent) for (const k of Object.keys(total)) total[k] += r.parent.usage[k];
    const result = {
      session: r.mode === 'resume' ? r.parent.id : randomUUID(),
      usage,
      total,
      report: out.raw ?? out.report + '\nVMAX: ' + out.status,
      items: {},
    };
    record(result);
    return result;
  };
}
export function check(...args) {
  return verifyNative(...args, async (tree) => ({
    exit: readFileSync(join(tree, 'answer.txt'), 'utf8') === 'verified' ? 0 : 1,
    stdout: '',
    stderr: 'expected verified',
  }));
}
export async function drive(s, fn, invoke = fake(fn), verify = check) {
  const calls = [];
  tick(s, (id, owner) => calls.push(run(s, id, owner, invoke, verify)));
  await Promise.all(calls);
}
