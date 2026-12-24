import { execFile } from 'node:child_process';
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { promisify } from 'node:util';
import { userEnv } from './provider.ts';

// Git is only looked at, to tell which files moved during a task. It never decides whether work may
// start or is finished. When it cannot be read, the report simply has no file list.
const exec = promisify(execFile);
const git = async (cwd: string, ...args: string[]) =>
  (
    await exec('git', ['--no-optional-locks', ...args], {
      cwd,
      env: { ...userEnv(), GIT_TERMINAL_PROMPT: '0' },
      encoding: 'utf8',
      windowsHide: true,
      timeout: 20000,
      maxBuffer: 32 * 1024 * 1024,
    })
  ).stdout;

export function enclosing(path: string) {
  for (let dir = path; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return dir;
    if (dirname(dir) === dir) return;
  }
}
// Repositories below a folder. A repository is not searched for further ones, links are not followed.
export function repositories(root: string, depth = 4) {
  const found: string[] = [];
  let left = 5000;
  const walk = (dir: string, level: number) => {
    let items;
    try {
      items = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (dir !== root && items.some((v) => v.name === '.git')) return void found.push(dir);
    if (level < depth)
      for (const v of items)
        if (v.isDirectory() && !v.name.startsWith('.') && v.name !== 'node_modules' && left-- > 0) walk(join(dir, v.name), level + 1);
  };
  walk(root, 0);
  return found;
}
type State = { repo: string; head: string; branch: string; files: Record<string, string> };
export type Seen = State[];
async function look(repo: string): Promise<State | undefined> {
  try {
    const [status, head, branch] = await Promise.all([
      git(repo, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'),
      git(repo, 'rev-parse', '--verify', '-q', 'HEAD').catch(() => ''),
      git(repo, 'branch', '--show-current').catch(() => ''),
    ]);
    const files: State['files'] = {};
    for (const line of status.split('\0').filter(Boolean)) {
      const path = line.slice(3),
        stat = lstatSync(join(repo, path), { throwIfNoEntry: false });
      // Staging alone is not an edit, so only the file itself counts.
      files[path] = stat ? stat.size + ':' + stat.mtimeMs : 'gone';
    }
    return { repo, head: head.trim(), branch: branch.trim(), files };
  } catch {}
}
export async function observe(folder: string): Promise<Seen> {
  const top = enclosing(folder);
  return (await Promise.all((top ? [top] : repositories(folder)).map(look))).filter((v) => v !== undefined);
}
export type Changes = { files: string[]; git: string[] };
export async function changes(folder: string, before: Seen, after: Seen): Promise<Changes> {
  const files = new Set<string>(),
    notes: string[] = [];
  for (const now of after) {
    const then = before.find((v) => v.repo === now.repo) ?? { ...now, files: {}, branch: now.branch };
    const at = (path: string) => join(relative(folder, now.repo).startsWith('..') ? '' : relative(folder, now.repo), path).replaceAll('\\', '/');
    for (const path of new Set([...Object.keys(then.files), ...Object.keys(now.files)]))
      if (then.files[path] !== now.files[path] && (path in now.files || then.head === now.head)) files.add(at(path));
    if (then.head !== now.head) {
      notes.push(at('') + ' HEAD ' + (then.head.slice(0, 8) || 'none') + ' -> ' + now.head.slice(0, 8));
      if (then.head)
        for (const path of (await git(now.repo, 'diff', '--name-only', '-z', then.head, now.head).catch(() => '')).split('\0').filter(Boolean)) files.add(at(path));
    }
    if (then.branch !== now.branch) notes.push(at('') + ' branch ' + (then.branch || 'detached') + ' -> ' + (now.branch || 'detached'));
  }
  return { files: [...files].sort(), git: notes };
}
