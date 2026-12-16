import { execFileSync } from 'node:child_process';
import {
  existsSync,
  readdirSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { cleanEnv } from './adapters.ts';
import { checkedPath, hash, hasCredential, inside, safePath, writable, type Rights } from './policy.ts';
import { createHash } from 'node:crypto';
import type { Files } from './contracts.ts';

// cmd/git.exe is a launcher that starts this binary. Calling it directly halves each call.
const windowsGit = () => {
  const root = join(process.env.ProgramFiles!, 'Git');
  const direct = join(root, 'mingw64', 'bin', 'git.exe');
  return existsSync(direct) ? direct : join(root, 'cmd', 'git.exe');
};
const gitBin = process.platform === 'win32' ? windowsGit() : '/usr/bin/git';
function git(cwd: string, args: string[], input?: string | Buffer, index?: string) {
  return raw(cwd, args, input, index).toString('utf8');
}
function raw(cwd: string, args: string[], input?: string | Buffer, index?: string): Buffer {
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
        input,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        timeout: 30000,
        maxBuffer: 130 * 1024 * 1024,
      },
    );
  } catch {
    throw Error('Git ' + args[0] + ' failed; inspect repository or worktree');
  }
}
// Line endings the user's own Git applies. Only this one setting is read from global config.
const endings = new Map<string, boolean>();
function convertsEndings(repo: string) {
  if (!endings.has(repo)) {
    let value = '';
    try {
      const { USERPROFILE, HOME, SystemRoot, ProgramData } = process.env;
      value = execFileSync(gitBin, ['config', '--get', 'core.autocrlf'], {
        cwd: repo,
        env: { USERPROFILE, HOME: HOME ?? USERPROFILE, SystemRoot, ProgramData },
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      // Unset means Git stores bytes as they are.
    }
    endings.set(repo, value === 'true');
  }
  return endings.get(repo)!;
}
// The bytes Git would store. A CRLF working copy of an LF file is not an edit, and an
// edited file keeps the convention already used in the repository.
function stored(repo: string, file: string, base: string, oid?: string) {
  const bytes = readFileSync(file);
  if (!bytes.includes('\r\n') || bytes.includes(0) || (oid && blob(bytes, base) === oid)) return bytes;
  const lf = Buffer.from(bytes.toString('latin1').replaceAll('\r\n', '\n'), 'latin1');
  if (oid ? blob(lf, base) === oid : convertsEndings(repo)) return lf;
  return oid && !raw(repo, ['cat-file', 'blob', oid]).includes('\r\n') ? lf : bytes;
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
type Entries = Map<string, { mode: string; oid: string }>;
// A commit never changes, so its file list is read once per process. Callers get a copy.
const manifests = new Map<string, Entries>();
function manifest(repo: string, base: string): Entries {
  const key = repo + '\0' + base;
  if (!manifests.has(key)) manifests.set(key, readManifest(repo, base));
  return new Map(manifests.get(key));
}
function readManifest(repo: string, base: string) {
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
const configs = new Map<string, string>();
function checkGit(repo: string) {
  const { mtimeMs, size } = statSync(join(repo, '.git', 'config'));
  const seen = mtimeMs + ':' + size;
  if (configs.get(repo) === seen) return;
  const keys = git(repo, ['config', '--name-only', '--list', '--no-includes']);
  if (
    /^(filter\.|include|core\.(worktree|attributesfile|sshcommand)|extensions\.worktreeconfig|diff\..*command|remote\..*promisor)/im.test(
      keys,
    )
  )
    throw Error('unsupported Git configuration, use a clean trusted checkout');
  configs.set(repo, seen);
}
// Commit and branch in one call.
function position(tree: string) {
  const [commit, ref] = git(tree, ['rev-parse', 'HEAD^{commit}', '--symbolic-full-name', 'HEAD']).trim().split(/\r?\n/);
  return { commit, ref };
}
export function setup(home: string, id: string, repo: string, base: string) {
  const tree = treePath(home, id);
  checkGit(repo);
  manifest(repo, base);
  mkdirSync(dirname(tree), { recursive: true });
  if (realpathSync(dirname(tree)) !== resolve(dirname(tree))) throw Error('worktree parent link');
  if (!existsSync(tree)) {
    // A cleaned-up worktree is recreated from its own branch when the Goal continues.
    const ref = git(repo, ['for-each-ref', '--format=%(objectname)', 'refs/heads/vmax/' + id]).trim();
    if (ref && ref !== base) throw Error('goal branch moved, use a new goal');
    git(repo, ['worktree', 'prune']);
    git(repo, ['worktree', 'add', '--no-checkout', ...(ref ? [tree, 'vmax/' + id] : ['-b', 'vmax/' + id, tree, base])]);
    git(tree, ['read-tree', base]);
    git(tree, ['checkout-index', '--all']);
  }
  return tree;
}
export type Change = { path: string; mode: string; oid: string | null };
// Out-of-scope edits are reported, not thrown, so the agent can be asked to undo them.
// A candidate with violations is never verified or published.
export type Candidate = { id: string; changes: Change[]; violations?: string[]; ignored?: string[] };
function violation(path: string, r: Rights, bytes?: Buffer) {
  try {
    writable(path, r);
  } catch {
    return path;
  }
  if (bytes && hasCredential(bytes.toString('latin1'))) return path + ' (contains a credential)';
}
function candidateOf(id: string, changes: Change[], violations: (string | undefined)[], ignored: string[] = []) {
  const bad = violations.filter((v) => v !== undefined);
  return { id, changes, ...(bad.length ? { violations: bad } : {}), ...(ignored.length ? { ignored } : {}) };
}
// Build output, caches and virtual environments under the repository's ignore rules are
// not part of a commit. They are skipped here and listed for the report.
function ignoredPaths(tree: string) {
  return git(tree, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'])
    .split('\0')
    .filter(Boolean);
}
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
  const at = position(tree);
  if (at.ref !== 'refs/heads/vmax/' + key || at.commit !== base)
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
// Read actual bytes. Git status can hide dirty files under skip-worktree or assume-unchanged.
export function inspect(tree: string, repo: string, key: string, base: string, r: Rights): Candidate {
  const tracked = identity(tree, repo, key, base);
  const changes: Change[] = [],
    violations: (string | undefined)[] = [];
  const ignored = ignoredPaths(tree),
    skip = new Set(ignored.map((p) => p.replace(/\/$/, '')));
  function visit(dir: string) {
    for (const leaf of readdirSync(join(tree, dir))) {
      if (!dir && leaf === '.git') continue;
      const path = safePath(dir ? dir + '/' + leaf : leaf);
      if (skip.has(path)) continue;
      const file = join(tree, path);
      const st = lstatSync(file);
      if (st.isSymbolicLink() || (st.isFile() && st.nlink !== 1) || !inside(tree, realpathSync(file)))
        throw Error('link escape blocked');
      if (st.isDirectory()) {
        visit(path);
        continue;
      }
      if (!st.isFile() || st.size > 128 * 1024 * 1024) throw Error('unsupported worktree file');
      const old = tracked.get(path);
      tracked.delete(path);
      const bytes = stored(repo, file, base, old?.oid),
        oid = blob(bytes, base);
      if (old?.oid === oid) continue;
      violations.push(violation(path, r, bytes));
      changes.push({ path, mode: old?.mode ?? '100644', oid });
    }
  }
  visit('');
  for (const [path, old] of tracked) {
    violations.push(violation(path, r));
    changes.push({ path, mode: old.mode, oid: null });
  }
  changes.sort((a, b) => a.path.localeCompare(b.path));
  return candidateOf(hash([base, changes]), changes, violations, ignored);
}

export type Checkout = { ref: string; index: string; baseline: string; readOnly: boolean };
function checkoutState(repo: string, base: string) {
  const { commit, ref } = position(repo);
  if (
    realpathSync(repo) !== resolve(repo) ||
    commit !== base ||
    !ref.startsWith('refs/heads/') ||
    !lstatSync(join(repo, '.git')).isDirectory()
  )
    throw Error('checkout HEAD or root changed');
  checkGit(repo);
  const index = hash([git(repo, ['ls-files', '--stage', '-z']), git(repo, ['ls-files', '-v', '-z'])]);
  const files = manifest(repo, base);
  const changes: Change[] = [],
    opaque: unknown[] = [];
  const extra = git(repo, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean);
  // Ignored data, venv and caches remain available locally. No ignored file enters a candidate.
  for (const path of new Set([...files.keys(), ...extra])) {
    const file = checkedPath(repo, path);
    const entry = files.get(path);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    // A nested repository or a huge local file is the user's, not a candidate.
    if (stat && !entry && (!stat.isFile() || stat.size > 128 * 1024 * 1024)) {
      opaque.push([path, stat.size, stat.mtimeMs]);
      continue;
    }
    if (stat && !stat.isFile()) throw Error('unsupported checkout file ' + path);
    const oid = stat ? blob(stored(repo, file, base, entry?.oid), base) : null;
    if (oid !== entry?.oid) changes.push({ path, mode: entry?.mode ?? '100644', oid });
  }
  const id = hash([base, ref, index, changes, ...(opaque.length ? [opaque] : [])]);
  return { ref, index, candidate: { changes, id }, opaque: opaque.length };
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
  return candidateOf(
    candidate.id,
    candidate.changes,
    candidate.changes.map((c) =>
      violation(c.path, r, c.oid ? readFileSync(checkedPath(repo, c.path)) : undefined),
    ),
  );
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
  const now = check();
  if (now.id !== verified.id || now.violations || !verified.changes.length) throw Error('unverified diff');
  const index = join(home, 'runs', key + '.index');
  git(tree, ['read-tree', base], undefined, index);
  for (const { path, oid, mode } of verified.changes) {
    if (!oid) {
      git(tree, ['update-index', '--force-remove', '--', path], undefined, index);
      continue;
    }
    const old = git(repo, ['ls-tree', base, '--', path]).split(/\s/)[2];
    const data = stored(repo, checkedPath(tree, path), base, old);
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
// Remove a worktree only when every byte in it is already committed on the goal branch.
export function cleanTree(home: string, key: string, repo: string, base: string, r: Rights) {
  const tree = treePath(home, key);
  if (!existsSync(tree)) return false;
  const c = inspect(tree, repo, key, base, r);
  if (c.changes.length) throw Error('uncommitted files kept');
  git(repo, ['worktree', 'remove', '--force', tree]);
  return true;
}
// Bring a finished Goal onto the branch the user is working on. Fast-forward only, and only
// when nothing of the user's would be touched: no merge, stash, reset or branch switch.
export function accept(home: string, key: string, repo: string, commit: string, direct?: Checkout) {
  checkGit(repo);
  verifyRef(repo, key, commit);
  const from = head(repo);
  const ref = git(repo, ['symbolic-ref', 'HEAD']).trim();
  if (from === commit) return { ref, commit, changed: false };
  if (git(repo, ['merge-base', from, commit]).trim() !== from)
    throw Error('checkout moved to another commit. Merge vmax/' + key + ' yourself');
  const entries = () => git(repo, ['ls-files', '--stage', '-z']);
  const pinned = entries();
  if (
    git(repo, ['diff-index', '--cached', '--name-only', from, '--']).length ||
    git(repo, ['ls-files', '-v', '-z'])
      .split('\0')
      .some((x) => x && !x.startsWith('H '))
  )
    throw Error('staged or flagged index entries present. Commit or unstage them first');
  const target = manifest(repo, commit),
    old = manifest(repo, from);
  const paths = [...new Set([...target.keys(), ...old.keys()])].filter(
    (p) => target.get(p)?.oid !== old.get(p)?.oid,
  );
  const onDisk = (p: string) => {
    const file = checkedPath(repo, p);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (stat && !stat.isFile()) throw Error('unexpected path type ' + p);
    return stat ? blob(stored(repo, file, from, (target.get(p) ?? old.get(p))?.oid), from) : undefined;
  };
  // A direct checkout already holds the result. A worktree result needs an untouched original.
  for (const p of paths)
    if (onDisk(p) !== (direct ? target : old).get(p)?.oid && onDisk(p) !== target.get(p)?.oid)
      throw Error('local edits in ' + p + '. Resolve them first');
  if (entries() !== pinned || head(repo) !== from) throw Error('checkout changed, retry');
  for (const p of paths) {
    const entry = target.get(p),
      file = checkedPath(repo, p);
    if (onDisk(p) === entry?.oid) continue;
    if (!entry) unlinkSync(file);
    else {
      mkdirSync(dirname(file), { recursive: true });
      const bytes = raw(repo, ['cat-file', 'blob', entry.oid]);
      const crlf = convertsEndings(repo) && !bytes.includes(0) && !bytes.includes('\r\n');
      writeFileSync(
        file,
        crlf ? Buffer.from(bytes.toString('latin1').replaceAll('\n', '\r\n'), 'latin1') : bytes,
      );
    }
  }
  git(repo, ['update-ref', '-m', 'vmax accept ' + key, ref, commit, from]);
  git(repo, ['read-tree', commit]);
  return { ref, from, commit, changed: true, files: paths };
}
