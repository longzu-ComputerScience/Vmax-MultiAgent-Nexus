import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomId, type Agent, type Session } from './common.ts';
import type { Goal } from './store.ts';

const tables = `
  CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,repo TEXT UNIQUE,workspace TEXT);
  CREATE TABLE IF NOT EXISTS goals(id TEXT PRIMARY KEY,idem TEXT UNIQUE,request TEXT,state TEXT,updated INTEGER,data TEXT);
  CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY,goal TEXT,rev INTEGER,ts INTEGER,kind TEXT,data TEXT);
  CREATE INDEX IF NOT EXISTS history ON events(goal,seq);
  CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,goal TEXT,provider TEXT,surface TEXT,session TEXT,cwd TEXT,delivery TEXT UNIQUE,
    started INTEGER,ended INTEGER,state TEXT,model TEXT,effort TEXT,promptChars INTEGER,hubChars INTEGER,usage TEXT,quota TEXT,report TEXT,evidence TEXT);
  CREATE UNIQUE INDEX IF NOT EXISTS one_turn ON runs(session) WHERE state='RUNNING';
  CREATE TABLE IF NOT EXISTS bindings(project TEXT,agent TEXT,session TEXT,cwd TEXT,used INTEGER,PRIMARY KEY(project,agent));
  CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT);`;

const json = (v: unknown) => (v ? JSON.parse(String(v)) : undefined);
// Moves a database of any earlier version to version 4. A full copy stays beside it.
export function migrate(db: DatabaseSync, home: string, tx: (fn: () => void) => void) {
  const version = () => Number(db.prepare('PRAGMA user_version').get()!.user_version);
  if (version() === 4) return;
  if (![0, 2, 3].includes(version())) throw Error('this database belongs to a newer version of Nexus');
  const has = (name: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  tx(() => {
    if (version() === 4) return;
    if (!has('goals')) return void db.exec(tables + 'PRAGMA user_version=4;');
    const busy = db.prepare("SELECT id FROM goals WHERE json_extract(data,'$.owner') IS NOT NULL OR json_extract(data,'$.p.delivery') IS NOT NULL").all();
    if (busy.length || running(Number(db.prepare("SELECT value FROM meta WHERE key='daemon'").get()?.value)))
      throw Error('a turn of the previous Hub version is still running' + (busy.length ? ' in goal ' + busy.map((r) => r.id).join(', ') : '') + '. Let it finish or cancel it with that version, wait a minute, then start this one');
    // Another connection copies the committed state, the write-ahead log included.
    const backup = join(home, 'hub-' + (version() === 3 ? '0.7' : version() === 2 ? '0.2' : '0.1') + '-' + randomId() + '.db');
    const copy = new DatabaseSync(join(home, 'hub.db'));
    try {
      copy.prepare('VACUUM INTO ?').run(backup);
    } finally {
      copy.close();
    }
    const cwds = new Map<string, string>();
    for (const e of db.prepare("SELECT data FROM events WHERE kind='dispatch'").all()) {
      const v = json(e.data);
      if (v.session && v.cwd) cwds.set(v.session, v.cwd);
    }
    const old = (name: string) => (has(name) ? db.prepare('SELECT * FROM ' + name).all() : []);
    const projects = old('projects'),
      bindings = old('bindings'),
      runs = old('runs');
    for (const b of bindings) cwds.set(String(b.session), String(b.cwd));
    db.exec('DROP TABLE IF EXISTS bindings; DROP TABLE IF EXISTS native_sessions; DROP TABLE IF EXISTS approvals; DROP TABLE IF EXISTS jobs; DROP TABLE runs; ALTER TABLE events RENAME TO old_events; DROP INDEX IF EXISTS history; ALTER TABLE goals RENAME TO old_goals; DROP TABLE projects;');
    db.exec(tables);
    db.exec('INSERT INTO events(seq,goal,rev,ts,kind,data) SELECT seq,goal,rev,ts,kind,data FROM old_events; DROP TABLE old_events; INSERT INTO goals SELECT id,idem,request,state,updated,data FROM old_goals; DROP TABLE old_goals;');
    // Only the workspace is kept of a policy. What it allowed or forbade no longer exists.
    for (const p of projects) db.prepare('INSERT INTO projects VALUES(?,?,?)').run(p.id, p.repo, json(p.policy)?.workspace ?? null);
    for (const b of bindings) db.prepare('INSERT INTO bindings VALUES(?,?,?,?,?)').run(b.project, b.provider, b.session, b.cwd, b.used);
    for (const r of runs)
      db.prepare('INSERT INTO runs VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
        r.id, r.goal, r.provider, r.surface ?? null, r.session, cwds.get(String(r.session)) ?? null, r.delivery ?? null, r.started, r.ended,
        r.state === 'RUNNING' ? 'LOST' : r.state, r.model ?? null, r.effort ?? null, r.promptChars, null, r.usage, r.quota_before ?? null, r.report ?? null, r.evidence,
      );
    for (const row of db.prepare('SELECT id,data FROM goals').all()) {
      const g = upgrade(json(row.data), home, cwds);
      db.prepare('UPDATE goals SET data=?,state=?,updated=? WHERE id=?').run(JSON.stringify(g), g.state, g.updated, g.id);
    }
    db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run('migrationBackup', backup);
    db.exec('PRAGMA user_version=4');
  });
}
function running(pid: number) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}
// A goal of Hub 0.7 or older. Its request, sessions, answers and results stay. Limits, checks and
// approvals of Nexus are gone, so a goal that waited for one of them can simply go on.
export function upgrade(o: any, home: string, cwds = new Map<string, string>()): Goal {
  const b = o.brief ?? {},
    p = o.p ?? {},
    plan: any[] = p.rights?.plan ?? [],
    step = plan[p.index] ?? plan.at(-1) ?? { runtime: b.runtime ?? 'codex' },
    planner = plan.find((v) => v.role === 'research'),
    maker = plan.find((v) => v.role === 'implement');
  const both = planner?.runtime === 'claude' && maker?.runtime === 'codex';
  const tree = p.place === 'worktree' ? join(home, 'worktrees', p.key) : undefined;
  const sessions: Partial<Record<Agent, Session>> = {};
  plan.forEach((v, i) => {
    const seen = p.panels?.[i],
      own = p.sessions?.[i]?.id,
      id = seen ?? own;
    if (id && v.role !== 'review') sessions[v.runtime as Agent] = { id, cwd: cwds.get(id) ?? tree ?? o.repo, ...(seen ? {} : { background: true }) };
  });
  const agent: Agent = step.role === 'review' ? (maker ?? step).runtime : step.runtime;
  const choice = (a: Agent) => {
    const v = plan.find((v) => v.runtime === a);
    return v?.keep && !v.keep.model ? { model: v.model } : {};
  };
  const answer = p.answer ?? p.research ?? (typeof p.plan === 'string' ? p.plan : p.plan?.summary);
  const over = ['COMPLETED', 'CANCELLED'].includes(o.state);
  const said = !!sessions[agent];
  const out = over || ['WAITING_QUOTA', 'WAITING_SESSION', 'PAUSED'].includes(o.state)
    ? { state: o.state, reason: o.reason }
    : o.state === 'AWAITING_APPROVAL'
      ? { state: 'NEEDS_INPUT', reason: o.reason }
      : ['BLOCKED', 'STAGNATED', 'EXHAUSTED', 'FAILED', 'WAITING_EXTERNAL'].includes(o.state) || !p.native
        ? { state: 'PAUSED', reason: 'stopped by an earlier Hub version (' + o.state + ': ' + o.reason + '). Resume or reply continues it' }
        : { state: 'QUEUED', reason: 'continued after the update' };
  const message = over ? undefined : [p.handoff, p.feedback, ...(p.notes ?? [])].filter(Boolean).join('\n\n') || (said ? 'Continue with the task.' : undefined);
  const legacy = {
    hub: '0.7 or older',
    revision: o.rev,
    route: p.route,
    commit: p.commit,
    branch: p.commit && !p.checkout?.before ? 'vmax/' + p.key : undefined,
    worktree: tree && existsSync(tree) ? tree : undefined,
    checks: p.current?.summary,
    review: typeof p.review === 'string' ? p.review : undefined,
  };
  return {
    id: o.id,
    project: o.project,
    created: o.created,
    updated: o.updated,
    ...out,
    brief: {
      text: b.objective ?? b.request ?? '',
      ...(b.acceptance?.criteria ? { context: 'Required behavior: ' + b.acceptance.criteria } : {}),
      to: both ? 'claude+codex' : agent,
      codex: choice('codex'),
      claude: choice('claude'),
      budget: {},
    },
    agent,
    ...(message ? { message } : {}),
    told: Object.fromEntries(Object.keys(sessions).map((k) => [k, true])),
    returns: !!p.returns,
    sessions,
    answers: answer ? { [agent]: String(answer) } : {},
    turns: p.calls ?? 0,
    spent: 0,
    changes: { files: (p.candidate?.changes ?? []).map((c: any) => c.path), git: p.candidate?.git ?? [] },
    ...(tree && existsSync(tree) ? { cwd: tree } : {}),
    legacy,
    recoveries: 0,
    due: 0,
    interval: 0,
    owner: null,
    pid: null,
    heartbeat: 0,
  };
}
