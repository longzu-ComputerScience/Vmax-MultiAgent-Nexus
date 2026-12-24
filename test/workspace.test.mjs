// The folder an agent session is open in and the Git repository of a project are two things.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, parse } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mayEdit } from '../bridge/hooks/register.js';
import { mailbox, registry } from '../dist/bridge.js';
import { detect } from '../dist/detect.js';
import { panel, selection, sessionCwd, settle } from '../dist/panel.js';
import { repositories, sessionDirs, sessionScope, whereabouts, workspaceRoot } from '../dist/places.js';
import { hash } from '../dist/policy.js';
import { sessions } from '../dist/session.js';
import { Store } from '../dist/store.js';
import { fixture, claim, direct, drive, policy, research } from './fixture.mjs';
import { temp } from './temp.mjs';

const real = process.env.USERPROFILE,
  read = registry.read;
after(() => {
  process.env.USERPROFILE = real;
  registry.read = read;
});
const git = (dir) => {
  mkdirSync(dir, { recursive: true });
  const run = (...args) => execFileSync('git', ['-c', 'user.name=F', '-c', 'user.email=f@localhost', '-c', 'core.hooksPath=NUL', '-c', 'commit.gpgSign=false', ...args], { cwd: dir, stdio: 'pipe' });
  run('init', '-q');
  writeFileSync(join(dir, 'a.txt'), 'a');
  run('add', '.');
  run('commit', '-qm', 'first');
  return dir;
};
// workspace/{repo, other (Git), data, artifacts}, the Hub folder is outside.
function project(extra = {}) {
  const root = realpathSync.native(temp('workspace')),
    work = join(root, 'work');
  mkdirSync(join(work, 'data'), { recursive: true });
  mkdirSync(join(work, 'artifacts'));
  const f = fixture(work, { ...policy, write: ['**'] });
  // The fixture keeps its Hub beside the repository. A real one is never inside the workspace.
  f.s.db.close();
  const home = join(root, 'hub'),
    s = new Store(home);
  const grants = { ...policy, write: ['**'], checkout: true, panel: true, workspace: work, ...extra };
  s.register('scratch', f.repo, grants);
  return { ...f, root, work, home, s, grants, submit: (b, id = 'scratch') => s.submit(id, randomUUID(), b).id };
}
// Sessions as the bridge and Claude's own registry report them.
function open(home, list) {
  const box = mailbox(home);
  for (const v of list)
    writeFileSync(join(box.root, 'live', v.session + '.json'), JSON.stringify({ model: 'claude-opus-5-6', mode: 'auto', status: 'idle', turns: 3, started: 1, at: Date.now(), version: 6, ...v }));
  registry.read = () => list.map((v) => ({ sessionId: v.session, cwd: v.cwd, kind: 'interactive', pid: 1, name: v.name, status: 'idle' }));
  return box;
}
const step = (g) => g.p.rights.plan[0];

test('a workspace must really contain the repository or lie in it, whatever way it is written', () => {
  const { repo, work, root, home } = project();
  mkdirSync(join(repo, 'packages', 'app'), { recursive: true });
  assert.equal(workspaceRoot(work, repo, home), work);
  assert.equal(workspaceRoot(work.toUpperCase().replace(/^C/, 'c').replaceAll('\\', '/') + '/', repo, home), work);
  assert.equal(workspaceRoot(repo, repo, home), undefined);
  assert.equal(workspaceRoot(join(repo, 'packages', 'app'), repo, home), join(repo, 'packages', 'app'));
  for (const [dir, why] of [
    [join(work, 'data'), /must contain/],
    [join(work, 'other'), /ENOENT|no such/],
    [parse(repo).root, /too wide/],
    [homedir(), /too wide/],
    [join(homedir(), '..'), /too wide/],
    [root, /overlaps the Hub/],
    [join(repo, '.git'), /unsafe path/],
    ['relative', /absolute/],
  ])
    assert.throws(() => workspaceRoot(dir, repo, home), why, dir);
  // A similar name is not a parent.
  mkdirSync(join(root, 'work2'));
  assert.throws(() => workspaceRoot(join(root, 'work2'), repo, home), /must contain/);
  // A junction counts as what it points to.
  symlinkSync(work, join(root, 'link'), 'junction');
  assert.equal(workspaceRoot(join(root, 'link'), repo, home), work);
  symlinkSync(join(root, 'work2'), join(work, 'away'), 'junction');
  assert.throws(() => workspaceRoot(join(work, 'away'), repo, home), /must contain/);
});

test('projects without a workspace behave and are stored as before, the workspace can be added later', () => {
  const f = fixture(temp('plain'), { ...policy, checkout: true, panel: true });
  const p = f.s.project('scratch');
  assert.deepEqual(sessionDirs(p), [f.repo]);
  assert.equal(whereabouts(p, f.repo, true, false), '');
  assert.deepEqual(sessionScope(p, f.repo, [['src/**']], ['x']), { write: [['src/**']], protected: ['x'] });
  const goal = f.s.goal(f.submit({ ...research, surface: 'headless' }));
  // Same digest as a policy that never knew the setting, so existing goals keep their session.
  assert.equal(goal.p.rights.digest, hash([{}, p.policy, {}]));
  assert.equal(Object.keys(p.policy).some((k) => ['workspace', 'folders'].includes(k)), false);
  assert.equal(f.s.db.prepare('PRAGMA user_version').get().user_version, 3);
  // The Hub folder of the fixture is in the parent folder, so that one is refused.
  assert.throws(() => f.s.access('scratch', { workspace: join(f.repo, '..') }), /drain/);
  f.s.control(goal.id, 'cancel');
  assert.throws(() => f.s.access('scratch', { workspace: join(f.repo, '..') }), /overlaps the Hub/);
});

test('access changes the workspace, drops bindings outside it and register stays idempotent', () => {
  const { s, repo, work, grants } = project();
  assert.equal(s.register('scratch', repo.toLowerCase(), { ...grants, workspace: work.replaceAll('\\', '/') }).policy.workspace, work);
  assert.throws(() => s.register('scratch', repo, { ...grants, workspace: undefined }), /different scope/);
  assert.throws(() => s.register('twin', repo, grants), /already registered as project scratch/);
  const bind = (cwd) => s.db.prepare('INSERT OR REPLACE INTO bindings VALUES(?,?,?,?,?,?,NULL)').run('scratch', 'claude', randomUUID(), cwd, 'checkout', 1);
  const count = () => s.db.prepare('SELECT count(*) n FROM bindings').get().n;
  bind(work);
  s.access('scratch', { workspace: work });
  assert.equal(count(), 1);
  s.access('scratch', { workspace: repo });
  assert.equal(count(), 0);
  assert.equal('workspace' in s.project('scratch').policy, false);
  for (const layer of [{ workspace: work }, { folders: ['data'] }])
    assert.throws(() => s.submit('scratch', randomUUID(), { ...direct, policy: layer }), /unrecognized/i);
});

test('several sessions share the workspace: listed with their folder, chosen by ID, foreign ones refused', async () => {
  const f = project(),
    [a, b, inRepo, foreign] = Array.from({ length: 4 }, () => randomUUID());
  open(f.home, [
    { session: a, cwd: f.work.replace(/^C/, 'c'), name: 'older', started: 1 },
    { session: b, cwd: f.work, name: 'newer', started: 2 },
    { session: inRepo, cwd: f.repo },
    { session: foreign, cwd: join(f.work, 'data') },
  ]);
  const list = await sessions(f.s, 'list', 'scratch', undefined, 'claude');
  assert.deepEqual(new Map(list.sessions.map((v) => [v.session, [v.cwd, v.name]])), new Map([[a, [f.work, 'older']], [b, [f.work, 'newer']], [inRepo, [f.repo, undefined]]]));
  const g = f.s.goal(f.submit({ ...research, runtime: 'claude', surface: 'panel' }));
  // More than one candidate, and also a single one, is a question for the user.
  assert.equal(selection(f.s, g, step(g), f.repo), '');
  await assert.rejects(sessions(f.s, 'bind', 'scratch', foreign, 'claude'), /unknown session.*open in/);
  const bound = await sessions(f.s, 'bind', 'scratch', b, 'claude');
  assert.deepEqual([bound.session, bound.cwd], [b, f.work]);
  assert.equal(selection(f.s, g, step(g), f.repo), b);
  assert.equal(sessionCwd(f.s, g, 'claude', b, f.repo), f.work);
  // Without a binding the open session itself tells its folder.
  assert.equal(sessionCwd(f.s, g, 'claude', inRepo, f.repo), f.repo);
  assert.equal(sessionCwd(f.s, g, 'claude', foreign, f.repo), undefined);
  // A session that worked for this project can be chosen again after its window was closed.
  open(f.home, []);
  await assert.rejects(sessions(f.s, 'bind', 'scratch', a, 'claude'), /unknown session/);
  f.s.record(g, 'dispatch', { provider: 'claude', session: a, cwd: f.work });
  assert.equal((await sessions(f.s, 'bind', 'scratch', a, 'claude')).cwd, f.work);
});

test('two repositories in one workspace never share a session', async () => {
  const f = project(),
    other = git(join(f.work, 'other')),
    id = randomUUID();
  f.s.register('second', other, f.grants);
  open(f.home, [{ session: id, cwd: f.work }]);
  await sessions(f.s, 'bind', 'scratch', id, 'claude');
  await assert.rejects(sessions(f.s, 'bind', 'second', id, 'claude'), /bound to project scratch/);
  const [row] = (await sessions(f.s, 'list', 'second', undefined, 'claude')).sessions;
  assert.equal(row.boundTo, 'scratch');
  // Pinning the ID in a brief is no way around it, and nothing is sent.
  const goal = f.submit({ ...research, runtime: 'claude', panelSession: id }, 'second');
  await drive(f.s, () => assert.fail('must not run'));
  const g = f.s.goal(goal);
  assert.equal(g.state, 'WAITING_SESSION');
  assert.match(g.reason, /bound to project scratch/);
  assert.equal(g.p.calls, 0);
  assert.deepEqual(repositories(f.work).sort(), [other, f.repo].sort());
});

test('a Codex session in the workspace is found, one of another folder is not', async () => {
  const f = project(),
    user = join(f.root, 'user'),
    [mine, away] = [randomUUID(), randomUUID()];
  mkdirSync(join(user, '.codex'), { recursive: true });
  const db = new DatabaseSync(join(user, '.codex', 'state_1.sqlite'));
  db.exec('CREATE TABLE threads(id,cwd,approval_mode,sandbox_policy,model,reasoning_effort,updated_at,tokens_used,archived,source,model_provider)');
  for (const [id, cwd] of [[mine, '\\\\?\\' + f.work], [away, join(f.work, 'data')]])
    db.prepare("INSERT INTO threads VALUES(?,?,'on-request','{\"type\":\"read-only\"}','gpt-6.2-sol','medium',5,0,0,'vscode','openai')").run(id, cwd);
  db.close();
  process.env.USERPROFILE = user;
  try {
    const list = await sessions(f.s, 'list', 'scratch', undefined, 'codex');
    assert.deepEqual(list.sessions.map((v) => [v.session, v.cwd]), [[mine, f.work]]);
    assert.equal((await sessions(f.s, 'bind', 'scratch', mine, 'codex')).cwd, f.work);
    await assert.rejects(sessions(f.s, 'bind', 'scratch', away, 'codex'), /unknown session/);
  } finally {
    process.env.USERPROFILE = real;
  }
});

test('the running hook gets the task scope relative to its own folder', () => {
  const { s, repo, work } = project({ folders: ['artifacts', 'run_*/**'] });
  const p = s.project('scratch');
  const scope = (cwd, write, locked = [], readOnly = false) => ({ ...sessionScope(p, cwd, write, locked), readOnly });
  const check = (cwd, task, rows) => {
    for (const [file, want] of rows) assert.equal(mayEdit(file, cwd, task), want, file);
  };
  check(work, scope(work, [['src/**', '**/*.md'], ['**']], ['src/gen/**']), [
    [join(repo, 'src', 'a.ts'), true],
    ['repo/docs/x.md', true],
    [join(repo, 'docs', 'x.ts'), false],
    [join(repo, 'src', 'gen', 'a.ts'), false],
    [join(work, 'src', 'a.ts'), false],
    [join(work, 'artifacts', 'deep', 'r.json'), true],
    [join(work, 'run_7', 'r.json'), true],
    // Data, another repository and files beside the project stay closed.
    [join(work, 'data', 'x.csv'), false],
    [join(work, 'other', 'a.txt'), false],
    [join(work, 'notes.md'), false],
    [join(work, 'repo2', 'src', 'a.ts'), false],
  ]);
  check(work, scope(work, [['**']], [], true), [[join(work, 'artifacts', 'a'), false], [join(repo, 'a'), false]]);
  // A session in a part of the repository.
  const app = join(repo, 'packages', 'app');
  check(app, scope(app, [['packages/*/src/**', '**/*.md'], ['**']], ['packages/app/src/gen/**']), [
    ['src/a.ts', true],
    ['src/gen/a.ts', false],
    ['deep/x.md', true],
    ['test/a.ts', false],
  ]);
  check(app, scope(app, [['docs/**'], ['**']]), [['src/a.ts', false]]);
  check(app, scope(app, [['**']], ['packages']), [['src/a.ts', false]]);
});

test('folders outside the repository are named one by one and never reach a repository', () => {
  const f = project();
  git(join(f.work, 'tools', 'other'));
  f.s.access('scratch', { folders: ['artifacts', 'holdout_*/**'] });
  assert.deepEqual(f.s.project('scratch').policy.folders, ['artifacts', 'holdout_*/**']);
  for (const [folder, why] of [
    ['**', /not everything/],
    ['*/**', /not everything/],
    ['tools', /reaches the Git repository.*own project/],
    ['tools/oth*', /reaches the Git repository/],
    ['repo', /Use write/],
    ['repo/data/**', /Use write/],
    ['re*/**', /Use write/],
    ['../elsewhere', /unsafe path/],
  ])
    assert.throws(() => f.s.access('scratch', { folders: [folder] }), why, folder);
  assert.throws(() => f.s.access('scratch', { folders: ['artifacts'], workspace: f.repo }), /needs a workspace/);
});

test('Git, changes and commits stay in the repository when the session is in the parent folder', async () => {
  const f = project();
  f.git('config', 'user.name', 'Owner');
  f.git('config', 'user.email', 'owner@localhost');
  writeFileSync(join(f.repo, 'note.txt'), 'uncommitted work of the user');
  const before = [f.git('rev-parse', 'HEAD'), f.git('status', '--short')];
  const id = f.submit({ ...direct, place: 'auto', surface: 'headless', files: [] });
  await drive(f.s, (_role, _prompt, _signal, r) => {
    assert.deepEqual([r.tree, r.cwd], [f.repo, f.repo]);
    writeFileSync(join(f.work, 'data', 'new.csv'), '1');
    return claim();
  });
  const g = f.s.goal(id);
  assert.equal(g.state, 'COMPLETED', g.reason);
  assert.deepEqual(g.p.candidate.changes.map((c) => c.path), ['answer.txt']);
  assert.equal(f.git('rev-parse', 'HEAD'), before[0]);
  assert.equal(f.git('status', '--short'), 'M answer.txt\n ' + before[1]);
  assert.equal(readFileSync(join(f.repo, 'note.txt'), 'utf8'), 'uncommitted work of the user');
  assert.equal(existsSync(join(f.work, '.git')), false);
  const text = whereabouts(f.s.project('scratch'), f.work, true, false);
  for (const part of [f.repo, 'run Git there', 'only read']) assert.ok(text.includes(part), part);
  assert.equal(whereabouts(f.s.project('scratch'), f.work, true, true), 'Repository: ' + f.repo);
});

test('recovery, result and stop follow the folder stored with the delivery, not a later setting', async () => {
  const f = project(),
    session = randomUUID(),
    box = open(f.home, [{ session, cwd: f.work }]);
  const g = f.s.goal(f.submit({ ...research, runtime: 'claude', surface: 'panel' }));
  const d = { key: randomUUID(), nonce: randomUUID(), attempt: 'x', provider: 'claude', session, cwd: f.work, created: Date.now(), expires: Date.now() + 30000 };
  g.p.delivery = d;
  const put = (more) => writeFileSync(join(box.root, 'out', d.key + '.json'), JSON.stringify({ key: d.key, nonce: d.nonce, session, cwd: f.work, at: Date.now(), state: 'done', reason: 'answer', answer: 'found\nVMAX: done', ...more }));
  const go = () =>
    panel(f.s, g, { step: step(g), tree: f.repo, cwd: sessionCwd(f.s, g, 'claude', session, f.repo), signal: new AbortController().signal, deadline: Date.now() + 9000 }, session, 'x', () => {}, () => assert.fail('sent twice'), () => {});
  put();
  assert.equal((await go()).report, 'found\nVMAX: done');
  assert.equal((await settle(f.s, g)).ended, true);
  // Same session and key, but a receipt from another folder is not the answer.
  put({ cwd: f.repo });
  await assert.rejects(go(), /identity mismatch/);
  await assert.rejects(settle(f.s, g), /identity mismatch/);
  // A delivery written before 0.7 has no folder and means the repository.
  delete g.p.delivery.cwd;
  assert.equal(sessionCwd(f.s, g, 'claude', session, f.repo), f.repo);
  assert.equal((await go()).session, session);
});

test('a moved or replaced workspace stops with its own reason and sends nothing', async () => {
  const f = project();
  open(f.home, []);
  // The sub folder of a repository can be renamed while Git still works.
  const app = join(f.repo, 'app');
  mkdirSync(app);
  f.s.access('scratch', { workspace: app });
  renameSync(app, join(f.repo, 'app2'));
  await assert.rejects(sessions(f.s, 'list', 'scratch'), /workspace folder moved/);
  symlinkSync(join(f.repo, 'app2'), app, 'junction');
  await assert.rejects(sessions(f.s, 'list', 'scratch'), /moved or became a link/);
});

test('detect finds the repository of a workspace, asks when there are several, and proposes a valid policy', () => {
  const f = project();
  const none = () => [];
  const one = detect(f.work, f.home, undefined, none);
  assert.deepEqual([one.repo, one.workspace, one.policy.workspace], [f.repo, f.work, f.work]);
  assert.deepEqual(one.workspaceFolders, ['artifacts', 'data', 'hub']);
  assert.ok(one.ask.some((v) => v.startsWith('folders:')));
  // The repository alone: sessions that are open around it are the hint.
  assert.equal(detect(f.repo, f.home, undefined, none).policy.workspace, undefined);
  const hint = detect(f.repo, f.home, undefined, () => [f.work.toLowerCase(), f.work, join(f.root, 'hub')]);
  assert.equal(hint.policy.workspace, f.work);
  assert.match(hint.notes.join(), /ask the user whether that is the workspace/);
  assert.equal(detect(f.repo, f.home, undefined, () => [f.work, f.repo]).policy.workspace, undefined);
  mkdirSync(join(f.repo, 'app'));
  const part = detect(join(f.repo, 'app'), f.home, undefined, none);
  assert.deepEqual([part.repo, part.workspace], [f.repo, join(f.repo, 'app')]);
  const other = git(join(f.work, 'other'));
  const many = detect(f.work, f.home, undefined, none);
  assert.deepEqual([many.repositories.toSorted(), many.policy], [[other, f.repo].toSorted(), undefined]);
  const chosen = detect(other, f.home, f.work, none);
  assert.deepEqual([chosen.repo, chosen.policy.workspace], [other, f.work]);
  assert.match(chosen.notes.join(), /not part of this project: repo/);
  assert.throws(() => detect(join(f.work, 'data'), f.home, undefined, none), /no Git repository/);
});
