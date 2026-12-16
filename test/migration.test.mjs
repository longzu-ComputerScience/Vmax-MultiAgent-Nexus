import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fixture } from './fixture.mjs';
import { hash } from '../dist/policy.js';
import { Store } from '../dist/store.js';
import { reverify } from '../dist/runner.js';
const cli = fileURLToPath(new URL('../bin/vmax.mjs', import.meta.url));
function legacy() {
  const { home, repo, s, git } = fixture();
  const db = s.db;
  db.exec(`PRAGMA user_version=0;
 DROP TABLE runs;
 CREATE TABLE runs(id TEXT PRIMARY KEY,goal TEXT,rev INTEGER,role TEXT,provider TEXT,
 started INTEGER,ended INTEGER,state TEXT,session TEXT UNIQUE,usage TEXT,promptChars INTEGER,evidence TEXT,digest TEXT);`);
  const policy = { read: ['example.txt'], write: ['answer.txt'] };
  db.prepare('UPDATE projects SET policy=?').run(JSON.stringify(policy));
  const base = git('rev-parse', 'HEAD');
  const brief = {
    objective: 'archived',
    files: ['answer.txt'],
    context: [],
    checks: [{ kind: 'equals', path: 'answer.txt', value: 'baseline' }],
  };
  const goal = {
    id: 'old',
    project: 'scratch',
    state: 'COMPLETED',
    reason: 'ok',
    repo,
    base,
    rev: 1,
    brief,
    owner: null,
    pid: null,
    created: 1,
    updated: 2,
    p: {
      rights: { digest: hash(policy) },
      files: { 'answer.txt': 'baseline' },
      commit: base,
      current: { id: 'old-report', passed: true, summary: 'ok' },
      route: 'execute',
      rounds: [],
      feedback: '',
      experiments: [],
      calls: 1,
    },
  };
  const scope = hash(['old-v1', brief, base, goal.p.rights.digest]);
  const dir = join(home, 'runs', 'r');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'evidence.json');
  writeFileSync(path, JSON.stringify({ scope }));
  git('worktree', 'add', '-q', '-b', 'vmax/old-v1', join(home, 'worktrees', 'old-v1'), base);
  db.prepare("INSERT INTO runs VALUES('r','old',1,'B','codex',1,2,'RETURNED','session','{}',12,?,?)").run(
    path,
    hash({ scope }),
  );
  for (const g of [goal, { ...goal, id: 'pending', state: 'QUEUED' }])
    db.prepare('INSERT INTO goals VALUES(?,?,?,?,?,?)').run(
      g.id,
      g.id,
      'hash',
      g.state,
      2,
      JSON.stringify(g),
    );
  db.prepare("INSERT INTO events(goal,rev,ts,kind,data) VALUES('old',1,1,'old','{}')").run();
  return { home, db, path };
}
test('0.1 backup includes WAL, old reports/verification survive, atomic upgrade is repeatable and sessions serialize', async () => {
  const { home, db, path } = legacy();
  const evidence = readFileSync(path);
  const s = new Store(home);
  const before = new DatabaseSync(s.meta('migrationBackup'), { readOnly: true });
  assert.equal(before.prepare('PRAGMA user_version').get().user_version, 0);
  assert.equal(before.prepare('SELECT state FROM goals WHERE id=?').get('pending').state, 'QUEUED');
  assert.equal(before.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  for (const table of ['projects', 'goals', 'runs']) {
    const count = 'SELECT count(*) AS n FROM ' + table;
    assert.equal(before.prepare(count).get().n, db.prepare(count).get().n);
  }
  assert.equal(s.goal('pending').state, 'BLOCKED');
  assert.match(s.goal('pending').reason, /0.1/);
  assert.throws(() => s.control('pending', 'resume'), /archived/);
  assert.equal(s.project('scratch').policy.read[0], 'example.txt');
  assert.equal((await reverify(s, s.goal('old'))).verification.passed, true);
  assert.deepEqual(evidence, readFileSync(path));
  const report = JSON.parse(
    execFileSync(process.execPath, [cli, 'goal', 'report', 'old', '--full', '--home', home], { encoding: 'utf8' }),
  );
  assert.equal(report.verificationId, 'old-report');
  assert.equal(report.runs[0].evidence, path);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 3);
  const after = new Store(home);
  assert.equal(after.meta('migrationBackup'), s.meta('migrationBackup'));
  assert.equal(readdirSync(home).filter((x) => x.startsWith('hub-0.1-')).length, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM events').get().n, 2);
  const start = db.prepare("INSERT INTO runs(id,session,state) VALUES(?,'session','RUNNING')");
  start.run('t2');
  assert.throws(() => start.run('t3'), /UNIQUE/);
  db.exec("UPDATE runs SET state='RETURNED' WHERE id='t2'");
  start.run('t3');
  assert.equal(db.prepare("SELECT count(*) AS n FROM runs WHERE session='session'").get().n, 3);
});
test('live runner prevents migration and failed DDL rolls back', () => {
  const { home, db } = legacy();
  db.prepare("UPDATE goals SET data=json_set(data,'$.owner','active','$.pid',?) WHERE id='pending'").run(
    process.pid,
  );
  assert.throws(() => new Store(home), /drain runner/);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 0);
  assert.equal(readdirSync(home).filter((x) => x.startsWith('hub-0.1-')).length, 0);
  db.exec(`UPDATE goals SET data=json_set(data,'$.owner',NULL,'$.pid',NULL);
 CREATE TRIGGER abort_upgrade BEFORE UPDATE ON goals BEGIN SELECT RAISE(ABORT,'injected'); END;`);
  assert.throws(() => new Store(home), /injected/);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM runs').get().n, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='old_runs'").get().n, 0);
  db.exec('DROP TRIGGER abort_upgrade');
  const s = new Store(home);
  assert.equal(s.goal('pending').state, 'BLOCKED');
});
