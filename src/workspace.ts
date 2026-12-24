import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  readdirSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { cleanEnv } from './adapters.ts';
import { checkedPath, hash, hasCredential, inside, isSensitive, safePath, same, writable, type Rights } from './policy.ts';
import { createHash } from 'node:crypto';

// cmd/git.exe is a launcher that starts this binary. Calling it directly halves each call.
const windowsGit = () => {
  const root = join(process.env.ProgramFiles!, 'Git');
  const direct = join(root, 'mingw64', 'bin', 'git.exe');
  return existsSync(direct) ? direct : join(root, 'cmd', 'git.exe');
};
const gitBin = process.platform === 'win32' ? windowsGit() : '/usr/bin/git';
// The user's own Git for a commit they asked for: their identity, hooks, signing and filters.
function userGit(repo: string, args: string[], paths: string[] = []) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  try {
    return execFileSync(gitBin, [...args, ...(paths.length ? ['--pathspec-from-file=-', '--pathspec-file-nul'] : [])], {
      cwd: repo,
      env: { ...env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', GIT_LITERAL_PATHSPECS: '1' },
      input: paths.join('\0'),
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      timeout: 300000,
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (e) {
    const { stderr, stdout } = e as { stderr?: string; stdout?: string };
    throw Error('git ' + args[0] + ' failed: ' + (stderr?.trim() || stdout?.trim() || 'no output').slice(-400));
  }
}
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
  const repo = realpathSync.native(path);
  if (
    same(repo, home) ||
    inside(repo, home) ||
    inside(home, repo) ||
    !same(realpathSync.native(git(repo, ['rev-parse', '--show-toplevel']).trim()), repo)
  )
    throw Error('invalid or overlapping project root');
  return repo;
}
export function head(path: string) {
  try {
    return git(path, ['rev-parse', '--verify', 'HEAD^{commit}']).trim();
  } catch {
    throw Error('the repository has no commit yet. Create a first commit, the Hub compares against it');
  }
}
export function treePath(home: string, id: string) {
  return join(home, 'worktrees', id);
}

type Entries = Map<string, { mode: string; oid: string }>;
// A commit never changes, so its file list is read once per process. Callers get a copy.
// A worktree is built from regular files only. In the user's own checkout links and submodules
// are theirs: links compare by their text, submodules are left out.
const manifests = new Map<string, Entries>();
function manifest(repo: string, base: string, own = false): Entries {
  const key = repo + '\0' + base + '\0' + own;
  if (!manifests.has(key)) manifests.set(key, readManifest(repo, base, own));
  return new Map(manifests.get(key));
}
function readManifest(repo: string, base: string, own: boolean) {
  const entries = new Map<string, { mode: string; oid: string }>();
  const names = new Set<string>();
  for (const line of git(repo, ['ls-tree', '-rz', base]).split('\0').filter(Boolean)) {
    if (own && line.startsWith('160000 ')) continue;
    const m = /^(100644|100755|120000) blob ([a-f0-9]{40,64})\t(.+)$/s.exec(line);
    if (own && m) {
      entries.set(m[3], { mode: m[1], oid: m[2] });
      continue;
    }
    if (!m || m[1] === '120000' || names.has(m[3].toLowerCase())) throw Error('non-regular or aliased Git entry');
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
export function position(tree: string) {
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
export type Candidate = {
  id: string;
  changes: Change[];
  violations?: string[];
  ignored?: string[];
  // Git state that moved during the task, for the report.
  git?: string[];
};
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

// The user's own checkout. `before` lists the files that differed from the base commit when the
// task started, so the task's changes are told apart from the ones that were already there.
// Git state is only observed: nothing here writes to the index, a branch or a file.
// Reading every file for each look is slow in a large repository. A file whose identity, size and
// times did not move still has the content that was hashed before.
const hashed = new Map<string, { stamp: string; oid: string }>();
function contentId(repo: string, file: string, base: string, oid?: string) {
  const { ino, size, mtimeNs, ctimeNs } = lstatSync(file, { bigint: true });
  const stamp = [ino, size, mtimeNs, ctimeNs, base.length, oid].join(' ');
  const known = hashed.get(file);
  if (known?.stamp === stamp) return known.oid;
  const id = blob(stored(repo, file, base, oid), base);
  // A write in the same instant could keep the times, so a brand-new change is read again.
  if (Date.now() - Number(mtimeNs / 1000000n) > 2000) hashed.set(file, { stamp, oid: id });
  return id;
}
type Dirty = Map<string, string | null>;
export type Checkout = {
  ref: string;
  index: string;
  head: string;
  before: [string, string | null][];
  readOnly: boolean;
};
function look(repo: string, base: string) {
  if (realpathSync(repo) !== resolve(repo)) throw Error('the project folder moved or became a link: ' + repo);
  const { commit, ref } = position(repo);
  const tracked = manifest(repo, base, true);
  const dirty: Dirty = new Map();
  // Staged new files are in the index only, so it is listed together with the untracked files.
  const listed = git(repo, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']).split('\0');
  for (const path of new Set([...tracked.keys(), ...listed.filter((p) => p && !p.endsWith('/'))])) {
    const entry = tracked.get(path),
      file = join(repo, path);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    let oid: string | null = null;
    if (stat?.isSymbolicLink()) oid = blob(Buffer.from(readlinkSync(file).replaceAll('\\', '/')), base);
    else if (stat?.isFile())
      oid =
        stat.size > 128 * 1024 * 1024
          ? 'large:' + stat.size + ':' + stat.mtimeMs
          : contentId(repo, file, base, entry?.oid);
    // A submodule or nested repository keeps its own history.
    else if (stat && !entry) continue;
    if (oid !== (entry?.oid ?? null)) dirty.set(path, oid);
  }
  return { ref, head: commit, index: hash(git(repo, ['ls-files', '--stage', '-z'])), tracked, dirty };
}
export function checkout(repo: string, base: string, readOnly: boolean): Checkout {
  const { ref, head, index, dirty } = look(repo, base);
  return { ref, head, index, before: [...dirty], readOnly };
}
// Copies of the user's uncommitted files, taken before an agent may edit the same files.
export function keepCopies(repo: string, dir: string, pin: Checkout) {
  let left = 64 * 1024 * 1024;
  for (const [path, oid] of pin.before) {
    const file = join(repo, path);
    const stat = oid === null ? undefined : lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile() || isSensitive(path) || stat.size > left || !inside(dir, resolve(dir, path))) continue;
    left -= stat.size;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    copyFileSync(file, join(dir, path));
  }
}
export function inspectCheckout(repo: string, base: string, r: Rights, pin: Checkout): Candidate {
  const now = look(repo, base),
    before: Dirty = new Map(pin.before);
  if (!pin.readOnly && now.ref !== pin.ref)
    throw Error(
      'branch changed from ' + short(pin.ref) + ' to ' + short(now.ref) + ' during the task. Switch back, then goal resume',
    );
  const changes: Change[] = [];
  for (const path of new Set([...before.keys(), ...now.dirty.keys()])) {
    if (before.get(path) === now.dirty.get(path)) continue;
    const entry = now.tracked.get(path);
    // Gone from the list means equal to the base again, or an untracked file that was removed.
    const oid = now.dirty.has(path) ? now.dirty.get(path)! : (entry?.oid ?? null);
    changes.push({ path, mode: entry?.mode ?? '100644', oid });
  }
  changes.sort((a, b) => a.path.localeCompare(b.path));
  const git = [
    now.head !== (pin.head ?? base) && 'HEAD moved from ' + (pin.head ?? base).slice(0, 8) + ' to ' + now.head.slice(0, 8),
    pin.head && now.index !== pin.index && 'the Git index changed',
  ].filter((v) => typeof v === 'string');
  return {
    ...candidateOf(hash([base, changes]), changes, pin.readOnly ? [] : changes.map((c) => violation(c.path, r))),
    ...(git.length ? { git } : {}),
  };
}
// Files that changed while no agent turn was running are the user's work. They join the starting
// state. A file the task already changed stays part of the task.
export function absorb(repo: string, base: string, pin: Checkout, task: Change[]) {
  const { dirty, ref } = look(repo, base);
  if (ref !== pin.ref) return [];
  const before: Dirty = new Map(pin.before),
    mine = new Set(task.map((c) => c.path)),
    seen: string[] = [];
  for (const path of new Set([...before.keys(), ...dirty.keys()])) {
    if (mine.has(path) || before.get(path) === dirty.get(path)) continue;
    if (dirty.has(path)) before.set(path, dirty.get(path)!);
    else before.delete(path);
    seen.push(path);
  }
  if (seen.length) pin.before = [...before];
  return seen;
}
const short = (ref: string) => (ref === 'HEAD' ? 'a detached HEAD' : ref.replace('refs/heads/', ''));
// Files of the task that already had uncommitted changes of the user. A commit would include them.
export function overlap(pin: Checkout, changes: Change[]) {
  const before = new Map(pin.before);
  return changes.map((c) => c.path).filter((path) => before.has(path));
}
// Commit exactly the task's files on the user's branch. Everything else that is staged, unstaged
// or untracked keeps its state. Returns undefined when nothing differs from HEAD.
export function commitTask(repo: string, pin: Checkout, changes: Change[], text: string) {
  const { ref } = position(repo);
  if (!ref.startsWith('refs/heads/')) throw Error('cannot commit on a detached HEAD. Switch to a branch first');
  if (ref !== pin.ref) throw Error('branch changed from ' + short(pin.ref) + ' to ' + short(ref) + ', nothing was committed');
  const secret = changes.find((c) => isSensitive(c.path));
  if (secret) throw Error(secret.path + ' is a sensitive file, nothing was committed');
  for (const { path, oid } of changes)
    if (oid && !oid.startsWith('large:') && hasCredential(readFileSync(join(repo, path)).toString('latin1')))
      throw Error(path + ' contains a credential, nothing was committed');
  const known = new Set(git(repo, ['ls-files', '--cached', '-z']).split('\0'));
  const fresh = changes.filter((c) => c.oid && !known.has(c.path)).map((c) => c.path);
  const paths = changes.filter((c) => c.oid || known.has(c.path)).map((c) => c.path);
  if (!paths.length) return;
  if (!fresh.length && !userGit(repo, ['diff', 'HEAD', '--name-only', '--', ...(paths.length < 200 ? paths : [])]).trim()) return;
  if (fresh.length) userGit(repo, ['add', '--intent-to-add'], fresh);
  try {
    userGit(repo, ['commit', '--quiet', '--only', '-m', text], paths);
  } catch (e) {
    if (fresh.length) userGit(repo, ['reset', '--quiet'], fresh);
    throw e;
  }
  return head(repo);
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
) {
  const tree = treePath(home, key);
  const check = () => inspect(tree, repo, key, base, r);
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
    base,
  ]);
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
