import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { drive, ports, repo } from './fixture.mjs';
import { temp } from './temp.mjs';
import { Store } from '../dist/store.js';

const plan = [{ role: 'research', runtime: 'claude', model: 'claude-opus-5-6', effort: 'high', keep: { model: false, effort: false } }, { role: 'implement', runtime: 'codex', model: 'gpt-6-luna', effort: 'low', keep: { model: true, effort: true } }];
// The database as Hub 0.7 (version 3), 0.2 (2) or 0.1 (0) left it.
function old(version = 3) {
  const home = join(realpathSync.native(temp('old')), 'hub'),
    path = join(home, '..', 'repo');
  mkdirSync(home);
  const git = repo(path),
    db = new DatabaseSync(join(home, 'hub.db'));
  db.exec(`CREATE TABLE projects(id TEXT PRIMARY KEY,repo TEXT UNIQUE,policy TEXT);
    CREATE TABLE goals(id TEXT PRIMARY KEY,idem TEXT UNIQUE,request TEXT,state TEXT,updated INTEGER,data TEXT);
    CREATE TABLE events(seq INTEGER PRIMARY KEY,goal TEXT REFERENCES goals(id),rev INTEGER,ts INTEGER,kind TEXT,data TEXT);
    CREATE INDEX history ON events(goal,seq);
    CREATE TABLE approvals(id TEXT PRIMARY KEY,goal TEXT,rev INTEGER,action TEXT,reason TEXT,state TEXT,created INTEGER);
    CREATE TABLE jobs(goal TEXT,rev INTEGER,id TEXT,state TEXT,note TEXT,PRIMARY KEY(goal,rev));
    CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT);`);
  if (version === 0) db.exec('CREATE TABLE runs(id TEXT PRIMARY KEY,goal TEXT,rev INTEGER,role TEXT,provider TEXT,started INTEGER,ended INTEGER,state TEXT,session TEXT UNIQUE,usage TEXT,promptChars INTEGER,evidence TEXT,digest TEXT);');
  else
    db.exec(`CREATE TABLE runs(id TEXT PRIMARY KEY,goal TEXT,rev INTEGER,role TEXT,provider TEXT,started INTEGER,ended INTEGER,state TEXT,session TEXT,usage TEXT,promptChars INTEGER,evidence TEXT,digest TEXT,
      mode TEXT,parent_session TEXT,model TEXT,effort TEXT,session_usage TEXT,weighted INTEGER,result_commit TEXT,report TEXT,quota_before TEXT,quota_after TEXT,items TEXT);
      CREATE UNIQUE INDEX one_active ON runs(session) WHERE state='RUNNING';`);
  if (version === 3)
    db.exec(`CREATE TABLE bindings(project TEXT REFERENCES projects(id),provider TEXT,session TEXT,cwd TEXT,place TEXT,confirmed INTEGER,used INTEGER,PRIMARY KEY(project,provider),UNIQUE(provider,session));
      CREATE TABLE native_sessions(provider TEXT,id TEXT,cwd TEXT,created INTEGER,PRIMARY KEY(provider,id));
      ALTER TABLE runs ADD COLUMN surface TEXT; ALTER TABLE runs ADD COLUMN delivery TEXT;`);
  db.exec('PRAGMA user_version=' + version);
  db.prepare('INSERT INTO projects VALUES(?,?,?)').run('p', path, JSON.stringify({ native: true, checkout: false, web: false, write: ['a.txt'], maxCalls: 3, workspace: join(home, '..') }));
  const base = git('rev-parse', 'HEAD');
  const goal = (id, state, p = {}, brief = {}, more = {}) => {
    const g = { id, project: 'p', repo: path, base, rev: 1, created: 1, updated: 2, state, reason: 'because', owner: null, pid: null, heartbeat: 0, effect: null, brief: { objective: 'old ' + id, acceptance: {}, ...brief },
      p: { native: version > 0, key: id + '-v1', rights: { plan: [plan[1]] }, index: 0, calls: 1, sessions: {}, notes: [], feedback: '', ...p }, ...more };
    db.prepare('INSERT INTO goals VALUES(?,?,?,?,?,?)').run(id, id, 'r', state, 2, JSON.stringify(g));
    db.prepare("INSERT INTO events(goal,rev,ts,kind,data) VALUES(?,1,1,'state','{}')").run(id);
    db.prepare("INSERT INTO runs(id,goal,rev,role,provider,started,ended,state,session,usage,promptChars,evidence,digest) VALUES(?,?,1,'implement','codex',1,2,'RETURNED',?,'{}',12,'C:/e.json','d')").run('r' + id, id, randomUUID());
  };
  return { home, path, git, db, goal };
}
test('0.7: history, sessions and bindings stay, limits are gone, unfinished goals go on', async () => {
  const { home, path, db, goal, git } = old(),
    claude = randomUUID(),
    codex = randomUUID(),
    ws = join(home, '..');
  db.prepare("INSERT INTO bindings VALUES('p','claude',?,?,'checkout',1,2)").run(claude, ws);
  goal('done', 'COMPLETED', { answer: 'the answer', panels: { 0: codex }, commit: 'abc', checkout: { before: [] }, candidate: { changes: [{ path: 'a.txt' }] } });
  goal('limit', 'EXHAUSTED', { panels: { 0: codex }, answer: 'so far' });
  goal('scope', 'AWAITING_APPROVAL', { panels: { 0: codex }, answer: 'changed other files' });
  goal('plan', 'WAITING_SESSION', { rights: { plan }, index: 1, panels: { 0: claude }, handoff: 'Step 1', returns: true }, { acceptance: { criteria: 'fast' } });
  git('worktree', 'add', '-q', '-b', 'vmax/tree-v1', join(home, 'worktrees', 'tree-v1'));
  goal('tree', 'QUEUED', { place: 'worktree' });
  db.prepare("INSERT INTO approvals VALUES('a','scope',1,'scope','x','PENDING',1)").run();
  const s = new Store(home);
  assert.deepEqual(s.projects(), [{ id: 'p', repo: path, workspace: ws }]);
  assert.deepEqual(s.binding('p', 'claude'), { id: claude, cwd: ws });
  const g = s.goal('done');
  assert.deepEqual([g.state, g.answers.codex, g.legacy.commit, g.changes.files[0], g.sessions.codex.id], ['COMPLETED', 'the answer', 'abc', 'a.txt', codex]);
  assert.equal(s.goal('limit').state, 'PAUSED');
  assert.match(s.goal('limit').reason, /earlier Hub version \(EXHAUSTED: because\)/);
  assert.equal(s.goal('scope').state, 'NEEDS_INPUT');
  assert.equal(s.goal('tree').cwd, join(home, 'worktrees', 'tree-v1'));
  assert.equal(s.db.prepare("SELECT evidence FROM runs WHERE id='rdone'").get().evidence, 'C:/e.json');
  assert.equal(s.db.prepare('SELECT count(*) n FROM events').get().n, 5);
  // Finished, limited and waiting goals all take more work, in their own sessions.
  s.reply('done', 'more');
  s.resume('limit');
  const p = ports(Array(6).fill('ok'));
  await drive(s, p);
  // Two of them share a session, so one waited for the other.
  await drive(s, p, Date.now() + 100000);
  for (const id of ['done', 'limit', 'plan', 'tree']) assert.equal(s.goal(id).state, id === 'plan' ? 'NEEDS_INPUT' : 'COMPLETED', id);
  const of = (text) => p.calls.find((c) => c.text.includes(text));
  assert.equal(of('more').session, codex);
  assert.match(of('Step 1').text, /old plan[\s\S]*Required behavior: fast/);
  assert.equal(p.calls.filter((c) => c.agent === 'claude')[0].session, claude);
  assert.equal(of('old tree').cwd, join(home, 'worktrees', 'tree-v1'));
  assert.equal(readdirSync(home).filter((f) => f.startsWith('hub-0.7-')).length, 1);
  assert.equal(new Store(home).goal('done').state, 'COMPLETED');
});
test('0.1 and 0.2 are moved directly, their reports stay readable', () => {
  for (const version of [0, 2]) {
    const { home, goal } = old(version);
    goal('done', 'COMPLETED', version ? { answer: 'yes' } : { plan: { summary: 'yes' } });
    goal('open', 'BLOCKED');
    const s = new Store(home);
    assert.equal(s.goal('done').answers.codex, 'yes');
    assert.equal(s.goal('open').state, 'PAUSED');
    const copy = new DatabaseSync(s.meta('migrationBackup'), { readOnly: true });
    assert.equal(copy.prepare('PRAGMA user_version').get().user_version, version);
    assert.equal(copy.prepare("SELECT state FROM goals WHERE id='open'").get().state, 'BLOCKED');
  }
});
test('a running turn of the old version is left alone, a failure changes nothing', () => {
  const { home, goal, db } = old();
  goal('busy', 'EXECUTING', { delivery: { key: 'k' } });
  assert.throws(() => new Store(home), /still running in goal busy/);
  db.exec("UPDATE goals SET data=json_remove(data,'$.p.delivery'); CREATE TRIGGER stop BEFORE UPDATE ON meta BEGIN SELECT RAISE(ABORT,'injected'); END; INSERT INTO meta VALUES('migrationBackup','x'); CREATE TRIGGER stop2 BEFORE INSERT ON meta BEGIN SELECT RAISE(ABORT,'injected'); END;");
  assert.throws(() => new Store(home), /injected/);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 3);
  assert.equal(db.prepare('SELECT count(*) n FROM approvals').get().n, 0);
  db.exec('DROP TRIGGER stop; DROP TRIGGER stop2');
  assert.equal(new Store(home).goal('busy').state, 'QUEUED');
});
