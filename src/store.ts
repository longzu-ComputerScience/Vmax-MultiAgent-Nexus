import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { type Brief, type Policy, briefSchema, name, restrictions } from './contracts.ts';
import { authorize, globalPolicy, hash, localPath, publicUrl, requireSafeText, safePath } from './policy.ts';
import { initial, next, type Progress, type Outcome } from './workflow.ts';
import { head, repoRoot } from './workspace.ts';

export interface Goal {
  id: string;
  project: string;
  repo: string;
  base: string;
  rev: number;
  brief: Brief;
  p: Progress;
  state: string;
  reason: string;
  created: number;
  updated: number;
  deadline: number;
  due: number;
  owner: string | null;
  pid: number | null;
  heartbeat: number;
  effect: string | null;
  recoveries: number;
  watchUntil: number;
  interval: number;
}
export const active = [
  'QUEUED',
  'PREPARING',
  'PLANNING',
  'REVISE_PLAN',
  'STRATEGY_REVIEW',
  'EXECUTING',
  'VERIFYING',
  'COMPLETION_REVIEW',
  'PUBLISHING',
];
export const terminal = ['CANCELLED', 'COMPLETED'];
export const randomId = () => randomUUID().replaceAll('-', '').slice(0, 16);
export function view(g: Goal) {
  return {
    id: g.id,
    project: g.project,
    revision: g.rev,
    route: g.p.route,
    state: g.state,
    reason: g.reason.slice(0, 600),
    round: g.p.rounds.length,
    calls: g.p.calls,
    updated: g.updated,
    due: g.state.startsWith('WAITING_') && g.due ? g.due : undefined,
    job: g.brief.job?.id,
  };
}

export class Store {
  db: DatabaseSync;
  home: string;
  constructor(location = process.env.VMAX_HUB_HOME ?? join(homedir(), '.vmax-hub')) {
    localPath(location);
    mkdirSync(resolve(location), { recursive: true });
    this.home = realpathSync(resolve(location));
    this.db = new DatabaseSync(join(this.home, 'hub.db'));
    this.db.exec(`PRAGMA busy_timeout=1200; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,repo TEXT UNIQUE,policy TEXT);
      CREATE TABLE IF NOT EXISTS goals(id TEXT PRIMARY KEY,idem TEXT UNIQUE,request TEXT,
        state TEXT,updated INTEGER,data TEXT);
      CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY,goal TEXT REFERENCES goals(id),
        rev INTEGER,ts INTEGER,kind TEXT,data TEXT);
      CREATE INDEX IF NOT EXISTS history ON events(goal,seq);
      CREATE TABLE IF NOT EXISTS approvals(id TEXT PRIMARY KEY,goal TEXT,rev INTEGER,
        action TEXT,reason TEXT,state TEXT,created INTEGER);
      CREATE TABLE IF NOT EXISTS jobs(goal TEXT,rev INTEGER,id TEXT,state TEXT,note TEXT,
        PRIMARY KEY(goal,rev));
      CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,goal TEXT,rev INTEGER,role TEXT,provider TEXT,
        started INTEGER,ended INTEGER,state TEXT,session TEXT UNIQUE,usage TEXT,promptChars INTEGER,evidence TEXT,digest TEXT);
      CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT);`);
  }
  tx<T>(fn: () => T) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  meta(key: string) {
    return this.db.prepare('SELECT value FROM meta WHERE key=?').get(key)?.value as string | undefined;
  }
  set(key: string, value: string) {
    this.db.prepare('INSERT OR REPLACE INTO meta VALUES (?,?)').run(key, value);
  }
  project(id: string) {
    const row = this.db.prepare('SELECT * FROM projects WHERE id=?').get(id);
    if (!row) throw Error('unknown project');
    return { id, repo: String(row.repo), policy: restrictions.parse(JSON.parse(String(row.policy))) };
  }
  register(id: string, path: string, policy: Policy) {
    name.parse(id);
    const repo = repoRoot(path, this.home);
    for (const f of [...(policy.read ?? []), ...(policy.write ?? [])]) safePath(f);
    policy.sources?.forEach(publicUrl);
    this.db.prepare('INSERT OR IGNORE INTO projects VALUES (?,?,?)').run(id, repo, JSON.stringify(policy));
    const existing = this.project(id);
    if (existing.repo !== repo || hash(existing.policy) !== hash(policy))
      throw Error('project already registered with different scope');
    return existing;
  }
  goal(id: string) {
    const row = this.db.prepare('SELECT data FROM goals WHERE id=?').get(id);
    if (!row) throw Error('unknown goal');
    return JSON.parse(String(row.data)) as Goal;
  }
  list(limit = 20) {
    return this.db
      .prepare('SELECT data FROM goals ORDER BY updated DESC LIMIT ?')
      .all(limit)
      .map((r) => JSON.parse(String(r.data)) as Goal);
  }
  record(g: Goal, kind: string, data: unknown) {
    this.db
      .prepare('INSERT INTO events(goal,rev,ts,kind,data) VALUES(?,?,?,?,?)')
      .run(g.id, g.rev, Date.now(), kind, JSON.stringify(data));
  }
  save(g: Goal, out?: Outcome) {
    if (out) {
      g.updated = Date.now();
      g.state = out.state;
      g.reason = out.reason;
      if (out.approval)
        this.db
          .prepare('INSERT INTO approvals VALUES (?,?,?,?,?,?,?)')
          .run(randomId(), g.id, g.rev, out.approval, g.reason, 'PENDING', g.updated);
      this.record(g, 'state', out);
    }
    this.db
      .prepare('UPDATE goals SET data=?,state=?,updated=? WHERE id=?')
      .run(JSON.stringify(g), g.state, g.updated, g.id);
  }
  revision(g: Goal, brief: Brief) {
    const project = this.project(g.project);
    const rights = authorize(globalPolicy(this.home), project.policy, brief);
    g.rev++;
    g.brief = brief;
    g.p = initial(rights);
    g.recoveries = 0;
    g.interval = 1000;
    g.due = 0;
    g.deadline = Date.now() + rights.minutes * 60000;
    this.record(g, 'brief', { brief, base: g.base, policy: rights.digest });
    if (brief.job) {
      this.db.prepare('INSERT INTO jobs VALUES(?,?,?,?,?)').run(g.id, g.rev, brief.job.id, 'RUNNING', '');
      g.watchUntil = Date.now() + brief.job.timeoutSeconds * 1000;
      this.save(g, { state: 'WAITING_EXTERNAL', reason: 'awaiting checkpoint ' + brief.job.id });
    } else this.save(g, { state: 'QUEUED', reason: 'new revision' });
  }
  submit(projectId: string, key: string, raw: unknown) {
    name.parse(key);
    requireSafeText(JSON.stringify(raw));
    const b = briefSchema.parse(raw);
    const req = hash([projectId, b]);
    const project = this.project(projectId);
    const duplicate = () => {
      const existing = this.db.prepare('SELECT id,request FROM goals WHERE idem=?').get(key);
      if (!existing) return;
      if (existing.request !== req) throw Error('idempotency key conflict');
      return { ...view(this.goal(String(existing.id))), duplicate: true };
    };
    const prior = duplicate();
    if (prior) return prior;
    const base = head(project.repo);
    return this.tx(() => {
      const old = duplicate();
      if (old) return old;
      const g = {
        id: randomId(),
        project: projectId,
        repo: project.repo,
        base,
        rev: 0,
        created: Date.now(),
        owner: null,
        pid: null,
        heartbeat: 0,
        effect: null,
      } as Goal;
      this.db.prepare('INSERT INTO goals(id,idem,request) VALUES(?,?,?)').run(g.id, key, req);
      this.revision(g, b);
      return { ...view(g), duplicate: false };
    });
  }
  control(id: string, op: string, note = '', replacement?: unknown) {
    return this.tx(() => {
      const g = this.goal(id);
      if (op === 'cancel' && g.state === 'CANCELLED') return view(g);
      if (terminal.includes(g.state) || g.effect === 'publish')
        throw Error('goal final or commit in progress');
      if (op === 'cancel' || op === 'amend')
        this.db.prepare("UPDATE approvals SET state='OBSOLETE' WHERE goal=? AND state='PENDING'").run(id);
      if (op === 'amend') {
        const brief = briefSchema.parse(
          replacement ?? { ...g.brief, objective: g.brief.objective + '\n' + note },
        );
        requireSafeText(JSON.stringify(brief));
        this.revision(g, brief);
      } else if (op === 'cancel') this.save(g, { state: 'CANCELLED', reason: 'cancelled by operator' });
      else if (op === 'pause' && [...active, 'WAITING_EXTERNAL', 'WAITING_QUOTA'].includes(g.state)) {
        this.save(g, { state: 'PAUSED', reason: 'paused by operator' });
      } else if (op === 'resume' && ['PAUSED', 'BLOCKED', 'WAITING_QUOTA', 'FAILED'].includes(g.state)) {
        if (g.owner) throw Error('runner draining, retry resume shortly');
        if (g.reason.includes('uncertain commit')) throw Error('inspect branch and amend');
        g.due = 0;
        this.save(
          g,
          g.brief.job && g.p.jobResult === undefined
            ? { state: 'WAITING_EXTERNAL', reason: 'resume watcher' }
            : next(g.p),
        );
      } else throw Error('invalid state transition');
      this.record(g, 'operator', { op });
      return view(g);
    });
  }
  resolve(id: string, allow: boolean, note: string) {
    return this.tx(() => {
      const row = this.db.prepare('SELECT * FROM approvals WHERE id=?').get(id);
      if (!row || row.state !== 'PENDING') throw Error('approval not pending');
      const g = this.goal(String(row.goal));
      if (g.state !== 'AWAITING_APPROVAL' || g.rev !== row.rev) throw Error('stale approval');
      if (allow && row.action === 'clarify' && !note.trim()) throw Error('operator note required');
      this.db.prepare('UPDATE approvals SET state=? WHERE id=?').run(allow ? 'APPROVED' : 'DENIED', id);
      if (allow && row.action === 'publish') g.p.approved = true;
      if (note) g.p.notes.push(requireSafeText(note));
      this.record(g, 'approval', { id, allow, note, action: row.action });
      this.save(g, allow ? next(g.p) : { state: 'CANCELLED', reason: 'operator declined' });
      return view(g);
    });
  }
  checkpoint(id: string, rev: number, job: string, state: string, note: string) {
    if (!['RUNNING', 'COMPLETE', 'FAILED'].includes(state)) throw Error('invalid job status');
    return this.tx(() => {
      const g = this.goal(id);
      const row = this.db.prepare('SELECT * FROM jobs WHERE goal=? AND rev=? AND id=?').get(id, rev, job);
      if (!row || g.rev !== rev || !['WAITING_EXTERNAL', 'PAUSED'].includes(g.state))
        throw Error('stale checkpoint');
      if (row.state !== 'RUNNING' && (row.state !== state || row.note !== note))
        throw Error('job already final');
      this.db
        .prepare('UPDATE jobs SET state=?,note=? WHERE goal=? AND rev=?')
        .run(state, requireSafeText(note), id, rev);
      this.record(g, 'checkpoint', { job, state, note });
      g.due = 0;
      this.save(g);
      return { job, state };
    });
  }
}
