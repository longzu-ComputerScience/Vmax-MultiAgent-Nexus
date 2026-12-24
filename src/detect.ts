import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { agents } from './bridge.ts';
import type { Policy } from './contracts.ts';
import { placed, repositories, workspaceRoot } from './places.ts';
import { inside, localPath, same } from './policy.ts';
import { checkout, head, repoRoot } from './workspace.ts';

const message = (e: unknown) => (e instanceof Error ? e.message : 'checkout not inspectable');

const openFolders = () => {
  try {
    return agents().filter((a) => a.kind === 'interactive').map((a) => a.cwd);
  } catch {
    return [];
  }
};
// The repository a path belongs to, going up from it.
function enclosing(path: string) {
  for (let dir = path; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return dir;
    if (dirname(dir) === dir) return;
  }
}
// A starting policy for ChatGPT to show the user. Nothing is registered or executed here.
export function detect(path: string, home: string, asked?: string, open = openFolders) {
  const start = realpathSync.native(path),
    top = enclosing(start);
  // The folder an agent works in may hold the repository, or several, or be a part of one.
  if (!top) {
    const found = repositories(start);
    if (!found.length) throw Error('no Git repository in this folder. Ask the user where it is, or to run git init');
    if (found.length > 1)
      return {
        workspace: start,
        repositories: found,
        next: 'Several repositories. Ask the user which one the task is about, then project detect --repo ONE --workspace ' + start,
      };
    return propose(found[0], home, asked ?? start, []);
  }
  return propose(top, home, asked ?? (same(top, start) ? undefined : start), open());
}
function propose(path: string, home: string, asked: string | undefined, open: string[]) {
  const repo = repoRoot(path, home);
  const notes: string[] = [];
  let workspace = asked && workspaceRoot(localPath(asked), repo, home);
  if (!asked) {
    // Sessions already open around the repository tell where the user works.
    const seen = new Map<string, string>();
    for (const dir of open)
      try {
        const at = workspaceRoot(dir, repo, home);
        if (at) seen.set(at.toLowerCase(), at);
      } catch {}
    if (seen.size && !open.some((dir) => same(dir, repo))) {
      if (seen.size === 1) workspace = [...seen.values()][0];
      notes.push('Claude sessions are open in ' + [...seen.values()].join(' and ') + ', not in the repository: ask the user whether that is the workspace');
    }
  }
  const wide = workspace && inside(workspace, repo) ? workspace : undefined;
  const others = wide ? repositories(wide).filter((dir) => !same(dir, repo)) : [];
  // Folders of the workspace beside the repositories, for example data sets and artifacts.
  const beside = wide
    ? readdirSync(wide, { withFileTypes: true })
        .filter((v) => v.isDirectory() && !v.name.startsWith('.') && ![repo, ...others].some((dir) => inside(join(wide, v.name), dir) || same(join(wide, v.name), dir)))
        .map((v) => v.name)
        .slice(0, 40)
    : [];
  if (others.length) notes.push('other repositories in the workspace, not part of this project: ' + others.map((dir) => relative(wide!, dir)).join(', '));
  const has = (file: string) => existsSync(join(repo, file));
  const top = readdirSync(repo);
  const checks: NonNullable<Policy['checks']> = {};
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
    workspace,
    workspaceFolders: beside.length ? beside : undefined,
    clean: changed === 0,
    instructions: ['AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md'].filter(has),
    policy: placed({
      ...(workspace ? { workspace } : {}),
      native: true,
      web: false,
      checkout: true,
      panel: false,
      write,
      protected: [],
      checks,
      approval: false,
    } satisfies Policy, repo, home),
    ask: [
      ...(workspace ? ['workspace: do your agent sessions run in ' + workspace + '? Git and checks stay in the repository.'] : []),
      ...(beside.length ? ['folders: which workspaceFolders may agents write to, for example artifacts? Leave out to keep them read-only.'] : []),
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
