import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Policy } from './contracts.ts';
import { checkout, head, repoRoot } from './workspace.ts';

const message = (e: unknown) => (e instanceof Error ? e.message : 'checkout not inspectable');

// A starting policy for ChatGPT to show the user. Nothing is registered or executed here.
export function detect(path: string, home: string) {
  const repo = repoRoot(path, home);
  const has = (file: string) => existsSync(join(repo, file));
  const top = readdirSync(repo);
  const checks: NonNullable<Policy['checks']> = {};
  const notes: string[] = [];
  const write = ['**'];
  if (has('package.json')) {
    const scripts = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).scripts ?? {};
    for (const name of ['typecheck', 'lint', 'test', 'build'])
      if (scripts[name] && !/--watch|\bwatch\b|no test specified/.test(scripts[name]))
        checks[name] = { argv: ['npm', 'run', '--silent', name], timeoutSeconds: 900 };
    write.push('package.json', '**/*.test.*', '**/*.spec.*');
    if (!has('node_modules')) notes.push('node_modules missing: run npm install before submitting a goal');
  }
  const python = ['pyproject.toml', 'requirements.txt', 'setup.py', 'pytest.ini'].some(has);
  if (python && (has('tests') || has('test')))
    checks.pytest = { argv: ['python', '-m', 'pytest', '-q', '-p', 'no:cacheprovider'], timeoutSeconds: 900 };
  for (const dir of ['tests', 'test', '__tests__']) if (top.includes(dir)) write.push(dir + '/**');
  if (!Object.keys(checks).length)
    notes.push('no test command found: agree on at least one named check with the user, for example a build or smoke script');
  if (['settings.json', 'settings.local.json'].some((f) => has(join('.claude', f))))
    notes.push('.claude settings present: headless Claude runs without project instructions, the panel is unaffected');
  let changed: number | undefined;
  try {
    changed = checkout(repo, head(repo), false).before.length;
  } catch (e) {
    notes.push(message(e));
  }
  if (changed) notes.push(changed + ' files have uncommitted changes: agents work with them in place and keep them');
  return {
    repo,
    clean: changed === 0,
    instructions: ['AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md'].filter(has),
    policy: {
      native: true,
      web: false,
      checkout: true,
      panel: false,
      write,
      protected: [],
      checks,
      approval: false,
    } satisfies Policy,
    ask: [
      'Run trusted agents in this repository with their native tools?',
      'checkout: may agents edit this repository in place, on its current branch? (default; true only after the user agrees)',
      'panel: deliver into the VS Code sessions so the user can watch?',
      'web: allow public web research?',
      'commit: nothing is committed unless the user asks for it in a task. Set false to forbid it altogether.',
      'protected: which tests or files must agents never change?',
    ],
    notes,
  };
}
