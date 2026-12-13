import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { cleanEnv } from './adapters.ts';
import { checkedPath, hash, inside, requireSafeText, publicUrl } from './policy.ts';
import type { Brief, Files } from './contracts.ts';

const gitBin =
  process.platform === 'win32' ? join(process.env.ProgramFiles!, 'Git', 'cmd', 'git.exe') : '/usr/bin/git';
function git(cwd: string, args: string[], input?: string, index?: string) {
  try {
    return execFileSync(
      gitBin,
      [
        '--no-optional-locks',
        '--no-replace-objects',
        '-c',
        'core.hooksPath=NUL',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'commit.gpgSign=false',
        '-c',
        'user.name=VMax Hub',
        '-c',
        'user.email=hub@localhost',
        ...args,
      ],
      {
        cwd,
        env: {
          ...cleanEnv(),
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
          GIT_TERMINAL_PROMPT: '0',
          GIT_ALLOW_PROTOCOL: '',
          GIT_NO_LAZY_FETCH: '1',
          GIT_LITERAL_PATHSPECS: '1',
          ...(index ? { GIT_INDEX_FILE: index } : {}),
        },
        encoding: 'utf8',
        input,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        timeout: 10000,
        maxBuffer: 8 * 1024 * 1024,
      },
    );
  } catch {
    throw Error('Git ' + args[0] + ' failed; inspect repository or worktree');
  }
}
export function repoRoot(path: string, home: string) {
  if (!/^[A-Za-z]:[\\/]|^\/[^/]/.test(path)) throw Error('local absolute project path required');
  const repo = realpathSync(path);
  if (
    repo === home ||
    inside(repo, home) ||
    inside(home, repo) ||
    realpathSync(git(repo, ['rev-parse', '--show-toplevel']).trim()) !== repo
  )
    throw Error('invalid or overlapping project root');
  return repo;
}
export function head(path: string) {
  return git(path, ['rev-parse', '--verify', 'HEAD^{commit}']).trim();
}
export function treePath(home: string, id: string) {
  return join(home, 'worktrees', id);
}
export function setup(home: string, id: string, repo: string, base: string, b: Brief) {
  const tree = treePath(home, id);
  const branch = 'vmax/' + id;
  if (!existsSync(tree)) {
    mkdirSync(dirname(tree), { recursive: true });
    git(repo, ['worktree', 'add', '--no-checkout', '-b', branch, tree, base]);
  }
  if (
    realpathSync(tree) !== resolve(tree) ||
    head(tree) !== base ||
    git(tree, ['symbolic-ref', 'HEAD']).trim() !== 'refs/heads/' + branch
  )
    throw Error('worktree mismatch');
  const scope = [...new Set([...b.context, ...b.files])];
  const files: Files = Object.create(null);
  // Materialize only explicitly authorized text blobs. Never run checkout filters
  // or read ignored/dirty data, credentials and project-local agent settings.
  for (const f of scope) {
    const path = checkedPath(tree, f);
    const entry = git(tree, ['ls-tree', '-z', base, '--', f]);
    if (!entry && b.files.includes(f)) continue;
    const match = entry.match(/^(100644|100755) blob ([0-9a-f]+)\t/);
    if (!match || entry.slice(match[0].length) !== f + '\0')
      throw Error('missing file or non-regular Git entry: ' + f);
    if (Number(git(tree, ['cat-file', '-s', match[2]])) > 40000) throw Error('file exceeds scope limit');
    const value = requireSafeText(git(tree, ['cat-file', 'blob', match[2]]));
    if (value.includes('\uFFFD')) throw Error('UTF-8 text required');
    if (!existsSync(path)) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, value, { flag: 'wx' });
    }
    files[f] = value;
  }
  git(tree, ['read-tree', base]);
  const paths = git(tree, ['ls-files', '-z'])
    .split('\0')
    .filter((p) => p && !scope.includes(p));
  if (paths.length) git(tree, ['update-index', '-z', '--skip-worktree', '--stdin'], paths.join('\0') + '\0');
  assertSnapshot(tree, base, files, b);
  return files;
}
export function assertSnapshot(tree: string, base: string, original: Files, b: Brief) {
  if (realpathSync(tree) !== resolve(tree) || head(tree) !== base) throw Error('stale worktree HEAD');
  for (const f of [...b.context, ...b.files]) {
    const path = checkedPath(tree, f);
    const current = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
    if (current !== (Object.hasOwn(original, f) ? original[f] : undefined))
      throw Error('stale worktree file ' + f);
  }
}
export function publish(home: string, id: string, base: string, b: Brief, original: Files, files: Files) {
  const tree = treePath(home, id);
  assertSnapshot(tree, base, original, b);
  if (git(tree, ['symbolic-ref', 'HEAD']).trim() !== 'refs/heads/vmax/' + id) throw Error('branch mismatch');
  const index = join(home, 'runs', id + '.index');
  git(tree, ['read-tree', base], undefined, index);
  const changed = b.files.filter((f) => Object.hasOwn(files, f) && files[f] !== original[f]);
  if (!changed.length) return base;
  for (const f of changed) {
    const mode = git(tree, ['ls-tree', base, '--', f]).startsWith('100755') ? '100755' : '100644';
    const blob = git(tree, ['hash-object', '-w', '--stdin'], files[f]).trim();
    git(tree, ['update-index', '--add', '--cacheinfo', mode, blob, f], undefined, index);
  }
  const root = git(tree, ['write-tree'], undefined, index).trim();
  const commit = git(tree, ['commit-tree', root, '-p', base, '-m', 'VMax goal ' + id]).trim();
  for (const f of changed) {
    const path = checkedPath(tree, f);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, files[f], { flag: Object.hasOwn(original, f) ? 'w' : 'wx' });
    if (readFileSync(path, 'utf8') !== files[f]) throw Error('write verification failed');
  }
  git(tree, ['update-ref', 'refs/heads/vmax/' + id, commit, base]);
  for (const f of changed) {
    const [mode, , oid] = git(tree, ['ls-tree', commit, '--', f]).split(/[\t ]/);
    git(tree, ['update-index', '--add', '--cacheinfo', mode, oid, f]);
  }
  if (head(tree) !== commit) throw Error('commit verification failed');
  return commit;
}
export async function fetchSources(urls: string[], signal: AbortSignal) {
  const sources: Files = Object.create(null);
  for (const url of urls) {
    const res = await fetch(publicUrl(url), {
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    });
    if (!res.ok || !res.body || !/^text\/(plain|html|markdown)/.test(res.headers.get('content-type') ?? ''))
      throw Error('public source unavailable');
    let size = 0;
    const chunks: Uint8Array[] = [];
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > 2_000_000) throw Error('source too large');
      chunks.push(chunk);
    }
    const page = Buffer.concat(chunks).toString();
    const content = page.match(/<main\b[^>]*>([\s\S]+?)<\/main>/i)?.[1] ?? page;
    const body = content
      .replace(/<(script|style|nav)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 12000);
    if (body.length < 30) throw Error('empty public source');
    sources[url] = requireSafeText(body);
  }
  return sources;
}
export function snapshot(files: Files) {
  return hash(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)));
}
