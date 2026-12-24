import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, matchesGlob, relative, resolve } from 'node:path';
import type { Policy } from './contracts.ts';
import { inside, localPath, pattern, safePath, same } from './policy.ts';

// A project has one Git repository. Its agent sessions may be open in another folder: one the user
// registered as its workspace, above the repository or inside it. Git, checks and headless runs
// always use the repository. Only native sessions use the workspace.
type Project = { repo: string; policy: Policy };
const slashes = (path: string) => path.replaceAll('\\', '/');
const above = (project: Project) => !!project.policy.workspace && inside(project.policy.workspace, project.repo);

// Being a parent folder is not enough, the user names it. These are never a workspace.
export function workspaceRoot(path: string, repo: string, home: string) {
  const dir = realpathSync.native(localPath(path));
  if (!lstatSync(dir).isDirectory()) throw Error('the workspace is not a folder');
  if (same(dir, repo)) return;
  if (inside(repo, dir)) safePath(slashes(relative(repo, dir)));
  else if (!inside(dir, repo)) throw Error('the workspace must contain the repository or lie inside it');
  if (dirname(dir) === dir || same(dir, homedir()) || inside(dir, homedir()))
    throw Error('the workspace is too wide. Name the project folder');
  if (same(dir, home) || inside(dir, home) || inside(home, dir)) throw Error('the workspace overlaps the Hub folder');
  return localPath(dir);
}
// Git repositories below a folder. A repository is not searched for further ones.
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
        // Links are not directories here, so the search never leaves the workspace.
        if (v.isDirectory() && !v.name.startsWith('.') && v.name !== 'node_modules' && left-- > 0)
          walk(join(dir, v.name), level + 1);
  };
  walk(root, 0);
  return found;
}
// Could the pattern reach the path, something above it or something in it?
function touches(folder: string, path: string) {
  const a = folder.toLowerCase().split('/'),
    b = path.toLowerCase().split('/');
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] === '**') return true;
    if (a[i] !== b[i] && !(a[i].includes('*') && matchesGlob(b[i], a[i].replace(/[[\](){}!+@?]/g, '\\$&')))) return false;
  }
  return true;
}
// Checks the workspace settings of a policy and stores the workspace in its canonical form.
export function placed(policy: Policy, repo: string, home: string): Policy {
  const { workspace: asked, folders, ...rest } = policy;
  const workspace = asked && workspaceRoot(asked, repo, home);
  if (folders?.length) {
    if (!workspace || !inside(workspace, repo)) throw Error('folders needs a workspace that contains the repository');
    const others = [repo, ...repositories(workspace)];
    for (const f of folders) {
      pattern(f);
      if (/^\*+$/.test(f.split('/')[0])) throw Error('folders must name folders of the workspace, not everything');
      const hit = others.find((dir) => touches(f, slashes(relative(workspace, dir))));
      if (hit)
        throw Error(
          'folder ' + f + ' reaches the Git repository ' + hit +
            (same(hit, repo) ? '. Use write for files of the repository' : '. Register that repository as its own project'),
        );
    }
  }
  return { ...rest, ...(workspace ? { workspace } : {}), ...(folders?.length ? { folders } : {}) };
}
// Where a native session of this work may be open. A worktree goal has sessions of its own.
export function sessionDirs(project: Project, tree = project.repo) {
  const { workspace } = project.policy;
  if (!workspace || !same(tree, project.repo)) return [tree];
  let real = '';
  try {
    real = realpathSync.native(workspace);
  } catch {}
  if (!same(real, workspace)) throw Error('the workspace folder moved or became a link: ' + workspace);
  return [tree, workspace];
}
// A repository pattern as seen from a folder inside the repository. ** can cover any part of the way.
function strip(path: string, way: string[]): string[] {
  if (!way.length) return [path];
  const [first, ...rest] = path.split('/');
  if (first === '**') return [path, ...(rest.length ? strip(rest.join('/'), way) : [])];
  return rest.length && touches(first, way[0]) ? strip(rest.join('/'), way.slice(1)) : [];
}
// Task scope for a session: the repository's patterns, relative to the folder the session is open in.
export function sessionScope(project: Project, cwd: string, write: string[][], locked: string[]) {
  if (same(cwd, project.repo)) return { write, protected: locked };
  if (inside(project.repo, cwd)) {
    const way = slashes(relative(project.repo, cwd)).split('/');
    const move = (list: string[]) => list.flatMap((v) => strip(v, way));
    // A protected folder that holds the whole session folder protects everything in it.
    const all = locked.some((v) => !v.includes('*') && (way.join('/') + '/').toLowerCase().startsWith(v.toLowerCase() + '/'));
    return { write: write.map(move), protected: all ? ['**'] : move(locked) };
  }
  const to = slashes(relative(cwd, project.repo)) + '/';
  // Files outside the repository are open only where the user named the folder.
  const extra = (project.policy.folders ?? []).map((f) => (f.includes('*') ? f : f + '/**'));
  return { write: write.map((list) => [...list.map((v) => to + v), ...extra]), protected: locked.map((v) => to + v) };
}
// What the agent has to know when its session is not open in the repository.
export function whereabouts(project: Project, cwd: string, edits: boolean, resumed: boolean) {
  if (same(cwd, project.repo)) return '';
  if (resumed) return 'Repository: ' + project.repo;
  const folders = project.policy.folders ?? [];
  return (
    'This session is open in ' + resolve(cwd) + '. The task is about the Git repository ' + project.repo +
    ': run Git there, file paths named here are relative to it.' +
    (!edits || !above(project)
      ? ''
      : folders.length
        ? ' Outside the repository write only in ' + folders.join(', ') + ' (relative to the session folder) and name what you created there.'
        : ' In the rest of the session folder only read.')
  );
}
