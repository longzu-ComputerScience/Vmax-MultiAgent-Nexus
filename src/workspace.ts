import { execFileSync } from 'node:child_process';
import {
  existsSync,
  readdirSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { cleanEnv } from './adapters.ts';
import { checkedPath, hash, inside, requireSafeText, safePath, writable, type Rights } from './policy.ts';
import { createHash } from 'node:crypto';
import type { Files } from './contracts.ts';

const gitBin =
  process.platform === 'win32' ? join(process.env.ProgramFiles!, 'Git', 'cmd', 'git.exe') : '/usr/bin/git';
function git(cwd: string, args: string[], input?: string | Buffer, index?: string) {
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
        'core.autocrlf=false',
        '-c',
        'core.protectNTFS=true',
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
        timeout: 30000,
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

export function snapshot(files: Files) {
  return hash(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)));
}
export function assertSnapshot(
  tree: string,
  base: string,
  original: Files,
  b: { context: string[]; files: string[] },
) {
  if (realpathSync(tree) !== resolve(tree) || head(tree) !== base) throw Error('stale worktree HEAD');
  for (const f of [...b.context, ...b.files]) {
    const path = checkedPath(tree, f);
    if (
      (existsSync(path) ? readFileSync(path, 'utf8') : undefined) !==
      (Object.hasOwn(original, f) ? original[f] : undefined)
    )
      throw Error('changed archived worktree');
  }
}
function manifest(repo: string, base: string) {
  const entries = new Map<string, { mode: string; oid: string }>();
  const names = new Set<string>();
  for (const line of git(repo, ['ls-tree', '-rz', base]).split('\0').filter(Boolean)) {
    const m = /^(100644|100755) blob ([a-f0-9]{40,64})\t(.+)$/.exec(line);
    if (!m || names.has(m[3].toLowerCase())) throw Error('non-regular or aliased Git entry');
    names.add(m[3].toLowerCase());
    entries.set(safePath(m[3]), { mode: m[1], oid: m[2] });
  }
  return entries;
}
function checkGit(repo: string) {
  const keys = git(repo, ['config', '--name-only', '--list', '--no-includes']);
  if (
    /^(filter\.|include|core\.(worktree|attributesfile|sshcommand)|extensions\.worktreeconfig|diff\..*command|remote\..*promisor)/im.test(
      keys,
    )
  )
    throw Error('unsupported Git configuration, use a clean trusted checkout');
}
export function setup(home: string, id: string, repo: string, base: string) {
  const tree = treePath(home, id);
  checkGit(repo);
  manifest(repo, base);
  mkdirSync(dirname(tree), { recursive: true });
  if (realpathSync(dirname(tree)) !== resolve(dirname(tree))) throw Error('worktree parent link');
  if (!existsSync(tree)) {
    git(repo, ['worktree', 'add', '--no-checkout', '-b', 'vmax/' + id, tree, base]);
    git(tree, ['read-tree', base]);
    git(tree, ['checkout-index', '--all']);
  }
  return tree;
}
export type Change = { path: string; mode: string; oid: string | null };
export type Candidate = { id: string; changes: Change[] };
function identity(tree: string, repo: string, key: string, base: string) {
  if (realpathSync(tree) !== resolve(tree) || lstatSync(tree).isSymbolicLink())
    throw Error('worktree path changed');
  const ptr = join(tree, '.git');
  const stat = lstatSync(ptr);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 2048) throw Error('invalid worktree pointer');
  const work = join(repo, '.git', 'worktrees', key);
  const line = readFileSync(ptr, 'utf8').trim();
  if (!line.startsWith('gitdir: ') || resolve(tree, line.slice(8)) !== work || realpathSync(work) !== work)
    throw Error('worktree metadata mismatch');
  checkGit(repo);
  if (git(tree, ['symbolic-ref', 'HEAD']).trim() !== 'refs/heads/vmax/' + key || head(tree) !== base)
    throw Error('stale worktree HEAD or branch');
  // Reject even staged-only edits, conflicts and intent-to-add entries.
  const staged = git(tree, ['ls-files', '--stage', '-z']).split('\0').filter(Boolean);
  const tracked = manifest(repo, base);
  if (
    staged.length !== tracked.size ||
    staged.some((line) => {
      const [meta, path] = line.split('\t'),
        entry = tracked.get(path);
      return !entry || meta !== entry.mode + ' ' + entry.oid + ' 0';
    })
  )
    throw Error('staged or conflicting changes, leave the index untouched');
  return tracked;
}
function blob(buf: Buffer, base: string) {
  return createHash(base.length === 40 ? 'sha1' : 'sha256')
    .update('blob ' + buf.length + '\0')
    .update(buf)
    .digest('hex');
}
// Read actual bytes, including ignored and untracked files. Git status can hide
// dirty files under skip-worktree/assume-unchanged or a modified ignore rule.
export function inspect(tree: string, repo: string, key: string, base: string, r: Rights): Candidate {
  const tracked = identity(tree, repo, key, base);
  const changes: Change[] = [];
  function visit(dir: string) {
    for (const leaf of readdirSync(join(tree, dir))) {
      if (!dir && leaf === '.git') continue;
      const raw = dir ? dir + '/' + leaf : leaf;
      const skills = /^\.(?:claude|codex)(?:\/skills)?$/i.test(raw);
      const path = skills ? raw : safePath(raw);
      const file = join(tree, path);
      const st = lstatSync(file);
      if (st.isSymbolicLink() || (st.isFile() && st.nlink !== 1) || !inside(tree, realpathSync(file)))
        throw Error('link escape blocked');
      if (st.isDirectory()) {
        if (skills && !raw.includes('/') && readdirSync(file).some((n) => n !== 'skills'))
          throw Error('unsupported project runtime settings');
        visit(path);
        continue;
      }
      if (skills) throw Error('invalid skills path');
      if (!st.isFile() || st.size > 128 * 1024 * 1024) throw Error('unsupported worktree file');
      const old = tracked.get(path);
      tracked.delete(path);
      const bytes = readFileSync(file),
        oid = blob(bytes, base);
      if (old?.oid === oid) continue;
      writable(path, r);
      requireSafeText(bytes.toString('utf8'));
      changes.push({ path, mode: old?.mode ?? '100644', oid });
    }
  }
  visit('');
  for (const [path, old] of tracked) {
    writable(path, r);
    changes.push({ path, mode: old.mode, oid: null });
  }
  changes.sort((a, b) => a.path.localeCompare(b.path));
  return { id: hash([base, changes]), changes };
}

export type Checkout = { ref: string; index: string; baseline: string; readOnly: boolean };
function checkoutState(repo: string, base: string) {
  if (
    realpathSync(repo) !== resolve(repo) ||
    head(repo) !== base ||
    !lstatSync(join(repo, '.git')).isDirectory()
  )
    throw Error('checkout HEAD or root changed');
  checkGit(repo);
  const ref = git(repo, ['symbolic-ref', 'HEAD']).trim();
  const index = hash([git(repo, ['ls-files', '--stage', '-z']), git(repo, ['ls-files', '-v', '-z'])]);
  const files = manifest(repo, base);
  const changes: Change[] = [];
  const extra = git(repo, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean);
  // Ignored data, venv and caches remain available locally. No ignored file enters a candidate.
  for (const path of new Set([...files.keys(), ...extra])) {
    const file = checkedPath(repo, path);
    const entry = files.get(path);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.size > 128 * 1024 * 1024)) throw Error('unsupported checkout file');
    const oid = stat ? blob(readFileSync(file), base) : null;
    if (oid !== entry?.oid) changes.push({ path, mode: entry?.mode ?? '100644', oid });
  }
  const id = hash([base, ref, index, changes]);
  return { ref, index, candidate: { changes, id } };
}
export function checkout(repo: string, base: string, readOnly: boolean, r?: Rights): Checkout | undefined {
  const { ref, index, candidate } = checkoutState(repo, base);
  if (
    !readOnly &&
    (candidate.changes.length ||
      git(repo, ['diff-index', '--cached', '--name-only', base, '--']).length ||
      git(repo, ['ls-files', '-v', '-z'])
        .split('\0')
        .some((x) => x && !x.startsWith('H ')))
  )
    return;
  if (!readOnly && r) {
    // Existing ignored data is available for reads, never an implicit write target.
    const ignored = git(repo, [
      'ls-files',
      '--others',
      '--ignored',
      '--exclude-standard',
      '--directory',
      '-z',
    ])
      .split('\0')
      .filter(Boolean);
    for (const entry of ignored) {
      const path = entry.toLowerCase();
      if (
        r.write.every((layer) =>
          layer.some((pattern) => {
            const p = pattern.toLowerCase();
            return (
              p === '**' ||
              p === path ||
              (p.endsWith('/**') && path.startsWith(p.slice(0, -2))) ||
              (path.endsWith('/') && p.startsWith(path))
            );
          }),
        )
      )
        return;
    }
  }
  return { ref, index, baseline: candidate.id, readOnly };
}
export function inspectCheckout(repo: string, base: string, r: Rights, pin: Checkout): Candidate {
  const { ref, index, candidate } = checkoutState(repo, base);
  if (ref !== pin.ref || index !== pin.index) throw Error('checkout branch or index changed');
  if (pin.readOnly) {
    if (candidate.id !== pin.baseline) throw Error('read-only checkout changed');
    return { id: candidate.id, changes: [] };
  }
  for (const c of candidate.changes) {
    writable(c.path, r);
    if (c.oid) requireSafeText(readFileSync(checkedPath(repo, c.path), 'utf8'));
  }
  return candidate;
}
export function verifyRef(repo: string, key: string, commit: string) {
  if (git(repo, ['rev-parse', '--verify', 'refs/heads/vmax/' + key]).trim() !== commit)
    throw Error('goal ref changed');
}
export function publish(
  home: string,
  key: string,
  repo: string,
  base: string,
  r: Rights,
  verified: Candidate,
  direct?: Checkout,
) {
  const tree = direct ? repo : treePath(home, key);
  const check = () => (direct ? inspectCheckout(repo, base, r, direct) : inspect(tree, repo, key, base, r));
  if (check().id !== verified.id || !verified.changes.length) throw Error('unverified diff');
  const index = join(home, 'runs', key + '.index');
  git(tree, ['read-tree', base], undefined, index);
  for (const { path, oid, mode } of verified.changes) {
    if (!oid) {
      git(tree, ['update-index', '--force-remove', '--', path], undefined, index);
      continue;
    }
    const data = readFileSync(checkedPath(tree, path));
    if (git(tree, ['hash-object', '-w', '--stdin'], data).trim() !== oid)
      throw Error('content changed after verification');
    git(tree, ['update-index', '--add', '--cacheinfo', mode, oid, path], undefined, index);
  }
  const root = git(tree, ['write-tree'], undefined, index).trim();
  const commit = git(tree, ['commit-tree', root, '-p', base, '-m', 'VMax goal ' + key]).trim();
  if (check().id !== verified.id) throw Error('changed during publication');
  git(repo, [
    'update-ref',
    '--no-deref',
    'refs/heads/vmax/' + key,
    commit,
    direct ? '0'.repeat(base.length) : base,
  ]);
  if (direct) {
    verifyRef(repo, key, commit);
    return commit;
  }
  git(tree, ['read-tree', commit]);
  if (inspect(tree, repo, key, commit, r).changes.length) throw Error('commit verification failed');
  return commit;
}
