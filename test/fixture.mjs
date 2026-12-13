import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { Store } from '../dist/store.js';
import { run } from '../dist/runner.js';
import { tick } from '../dist/daemon.js';

export const source = 'https://www.rfc-editor.org/rfc/rfc2606.txt';
export const policy = { read: ['example.txt'], write: ['answer.txt', 'double.js'], sources: [source] };
export const direct = {
  objective: 'Replace answer.txt with exactly the text verified, without a newline.',
  risk: 'routine',
  route: 'execute',
  files: ['answer.txt'],
  checks: [{ kind: 'equals', path: 'answer.txt', value: 'verified' }],
};
export const research = {
  objective: 'What are the reserved top-level domains in RFC 2606? Cite the supplied text.',
  route: 'research',
  sources: [source],
  policy: { maxCalls: 3 },
};
export function fixture(root = mkdtempSync(join(tmpdir(), 'vmax-test-'))) {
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
  s.register('scratch', repo, policy);
  const submit = (b = direct, key = randomUUID()) => s.submit('scratch', key, b).id;
  return { root, repo, home, s, git, submit };
}
export const claim = (content = 'verified', id = 'direct', path = 'answer.txt') => ({
  observations: 'completed',
  blockers: '',
  experiments: [
    {
      id,
      status: 'done',
      what_was_done: 'candidate',
      metrics: [],
      deviation: '',
      files: [{ path, content }],
    },
  ],
});
export const review = (id, ok = true) => ({
  verdict: ok ? 'accept' : 'reject',
  intent_met: ok,
  concerns: ok ? [] : ['setup outside timer'],
  evidence: ['checked candidate and cold cost'],
  verificationId: id,
});
export function fake(fn) {
  return async (_dir, role, input, _cap, signal, audit, dispatch) => {
    audit({ state: 'READY', reason: 'simulation', at: Date.now() });
    dispatch();
    const output = await fn(role, input, signal);
    return { output, session: randomUUID(), usage: {}, promptChars: input.length };
  };
}
export async function drive(s, fn, invoke = fake(fn)) {
  const calls = [];
  tick(s, (id, owner) => calls.push(run(s, id, owner, invoke)));
  await Promise.all(calls);
}
