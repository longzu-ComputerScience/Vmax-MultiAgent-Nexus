import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, realpathSync, existsSync, lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { type Brief, type Policy, parseBrief, name, restrictions } from './contracts.ts';
import { same as samePath, sameRights, authorize, globalPolicy, hash, localPath, pattern, inside, requireSafeText } from './policy.ts';
import { initial, next, reviewOnly, type Progress, type Outcome } from './workflow.ts';
import { placed, sessionDirs } from './places.ts';
import { head, position, repoRoot } from './workspace.ts';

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
  // Since when the goal waits for quota, the user or the operator. Not working time.
  idle?: number;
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
  'EXECUTING',
  'VERIFYING',
  'COMPLETION_REVIEW',
  'PUBLISHING',
];
export const terminal = ['CANCELLED', 'COMPLETED'];
export const interrupted =
  'A previous attempt at this task was interrupted. Files may contain partial work. Inspect the current diff, then finish the task.';
export const randomId = () => randomUUID().replaceAll('-', '').slice(0, 16);
export function view(g: Goal) {
  return {
    id: g.id,
    project: g.project,
    revision: g.rev,
    route: g.p.route,
    place: g.p.place,
    // The provider process of a paused or cancelled Goal is still being shut down.
    draining: g.owner && !active.includes(g.state) ? true : undefined,
    session: g.p.delivery?.session ?? g.p.panels?.[g.p.index],
    surface: g.p.surface,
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
    if (
      lstatSync(resolve(location)).isSymbolicLink() ||
      realpathSync(resolve(location)) !== resolve(location)
    )
      throw Error('use canonical Hub home without links');
    this.home = localPath(realpathSync(resolve(location)));
    const path = join(this.home, 'hub.db');
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
    const version = () => Number(this.db.prepare('PRAGMA user_version').get()!.user_version);
    if (version() === 3) return;
    if (![0, 2].includes(version())) throw Error('unsupported Hub database version');
    this.tx(() => {
      if (version() === 3) return;
      const v2 = version() === 2;
      const old = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='goals'").get();
      if (old) {
        const daemon = Number(this.meta('daemon'));
        const alive = (pid: number) => {
          if (!pid) return false;
          try {
            process.kill(pid, 0);
            return true;
          } catch (e) {
            return (e as NodeJS.ErrnoException).code !== 'ESRCH';
          }
        };
        if (
          alive(daemon) ||
          this.db
            .prepare(
              "SELECT 1 FROM goals WHERE json_extract(data,'$.owner') IS NOT NULL OR json_extract(data,'$.pid') IS NOT NULL",
            )
            .get() ||
          this.db.prepare("SELECT 1 FROM runs WHERE state='RUNNING'").get()
        )
          throw Error('stop previous daemon and drain runner leases before migration');
        // BEGIN IMMEDIATE excludes writers. A second connection copies committed pages including WAL.
        const snapshot = new DatabaseSync(path);
        const backup = join(this.home, (v2 ? 'hub-0.2-' : 'hub-0.1-') + randomId() + '.db');
        try {
          snapshot.prepare('VACUUM INTO ?').run(backup);
        } finally {
          snapshot.close();
        }
        this.set('migrationBackup', backup);
        if (!v2) this.db.exec('ALTER TABLE runs RENAME TO old_runs');
      }
      this.db.exec(`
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
        started INTEGER,ended INTEGER,state TEXT,session TEXT,usage TEXT,promptChars INTEGER,evidence TEXT,digest TEXT,
        mode TEXT,parent_session TEXT,model TEXT,effort TEXT,session_usage TEXT,weighted INTEGER,result_commit TEXT,report TEXT,
        quota_before TEXT,quota_after TEXT,items TEXT);
      CREATE INDEX IF NOT EXISTS run_session ON runs(session);
      CREATE UNIQUE INDEX IF NOT EXISTS one_active ON runs(session) WHERE state='RUNNING';
      CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT);`);
      if (old && !v2) {
        this.db
          .exec(`INSERT INTO runs(id,goal,rev,role,provider,started,ended,state,session,usage,promptChars,evidence,digest) SELECT * FROM old_runs;
          DROP TABLE old_runs;
          UPDATE approvals SET state='OBSOLETE' WHERE state='PENDING';`);
        for (const row of this.db
          .prepare("SELECT data FROM goals WHERE state NOT IN ('COMPLETED','CANCELLED')")
          .all()) {
          const goal = JSON.parse(String(row.data));
          goal.effect = null;
          this.save(goal, {
            state: 'BLOCKED',
            reason: '0.1 archived, register native scope and submit a new 0.2 goal',
          });
        }
      }
      this.db
        .exec(`CREATE TABLE IF NOT EXISTS bindings(project TEXT REFERENCES projects(id),provider TEXT,session TEXT,cwd TEXT,place TEXT,confirmed INTEGER,used INTEGER,PRIMARY KEY(project,provider),UNIQUE(provider,session));
        CREATE TABLE IF NOT EXISTS native_sessions(provider TEXT,id TEXT,cwd TEXT,created INTEGER,PRIMARY KEY(provider,id));
        ALTER TABLE runs ADD COLUMN surface TEXT;
        ALTER TABLE runs ADD COLUMN delivery TEXT;
        CREATE UNIQUE INDEX IF NOT EXISTS one_delivery ON runs(delivery) WHERE delivery IS NOT NULL;
        PRAGMA user_version=3;`);
    });
    this.db.exec('PRAGMA journal_mode=WAL');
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
    policy = restrictions.parse(policy);
    const repo = localPath(repoRoot(localPath(path), this.home));
    for (const f of policy.write ?? []) pattern(f);
    for (const dir of policy.tools ?? []) {
      localPath(dir);
      if (
        !existsSync(dir) ||
        !lstatSync(dir).isDirectory() ||
        realpathSync(dir) !== resolve(dir) ||
        dir.includes(';') ||
        inside(repo, dir) ||
        inside(this.home, dir) ||
        dir === repo ||
        dir === this.home
      )
        throw Error('untrusted tool directory');
    }
    policy = restrictions.parse(placed(policy, repo, this.home));
    requireSafeText(JSON.stringify(policy));
    const other = this.db.prepare('SELECT id FROM projects WHERE repo=? COLLATE NOCASE AND id<>?').get(repo, id);
    if (other) throw Error('repository already registered as project ' + other.id);
    this.db.prepare('INSERT OR IGNORE INTO projects VALUES (?,?,?)').run(id, repo, JSON.stringify(policy));
    const existing = this.project(id);
    if (!samePath(existing.repo, repo) || hash(existing.policy) !== hash(policy))
      throw Error('project already registered with different scope');
    return existing;
  }
  access(id: string, flags: Policy) {
    if (!Object.keys(flags).length || Object.keys(flags).some((k) => !['checkout', 'panel', 'commit', 'workspace', 'folders'].includes(k)))
      throw Error('only checkout, panel, commit, workspace and folders may be changed');
    return this.tx(() => {
      const project = this.project(id);
      if (!project.policy.native) throw Error('native project required');
      if (
        this.db
          .prepare(
            `SELECT 1 FROM goals WHERE json_extract(data,'$.project')=? AND
       (state NOT IN ('COMPLETED','CANCELLED') OR json_extract(data,'$.owner') IS NOT NULL OR json_extract(data,'$.p.delivery') IS NOT NULL)`,
          )
          .get(id)
      )
        throw Error('drain project goals before changing access');
      this.db
        .prepare('UPDATE projects SET policy=? WHERE id=?')
        .run(JSON.stringify(placed(restrictions.parse({ ...project.policy, ...flags }), project.repo, this.home)), id);
      if (flags.panel === false) this.db.prepare('DELETE FROM bindings WHERE project=?').run(id);
      if (flags.workspace) {
        // A session in a folder that no longer belongs to the project must be chosen again.
        const dirs = sessionDirs(this.project(id));
        for (const b of this.db.prepare("SELECT session,cwd FROM bindings WHERE project=? AND place<>'worktree'").all(id))
          if (!dirs.some((dir) => samePath(dir, String(b.cwd))))
            this.db.prepare('DELETE FROM bindings WHERE project=? AND session=?').run(id, String(b.session));
      }
      return this.project(id);
    });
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
      if (['WAITING_QUOTA', 'AWAITING_APPROVAL', 'PAUSED', 'BLOCKED'].includes(out.state)) g.idle ??= g.updated;
      else if (g.idle) {
        g.deadline += g.updated - g.idle;
        delete g.idle;
      }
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
  revision(g: Goal, brief: Brief, start?: 'research') {
    const project = this.project(g.project);
    const prior = g.p;
    // Work that lives in a worktree continues there, also when an older goal got one by default.
    const stay = prior?.place === 'worktree' && brief.place === 'auto';
    if (stay) brief = { ...brief, place: 'worktree' };
    const rights = authorize(globalPolicy(this.home), project.policy, brief);
    const now = head(project.repo);
    // Follow-up on finished work: continue from its commit, with the same session when possible.
    const finished = g.state === 'COMPLETED';
    const done = finished && prior?.commit ? prior.commit : undefined;
    // In the user's own checkout the files count, not where HEAD is.
    const own = !!prior?.checkout?.before && !prior.checkout.readOnly && brief.place !== 'worktree';
    // After a commit or on another branch the comparison starts again from the files as they are.
    const again = own && (!!done || position(project.repo).ref !== prior.checkout!.ref);
    const same = own || now === g.base || now === done;
    const implement = Math.max(
      0,
      rights.plan.findIndex((step) => step.role === 'implement'),
    );
    const planner = rights.plan.findIndex((step) => step.role === 'research');
    if (start && planner < 0) throw Error('this goal has no research step. Submit a research goal to Claude instead');
    // Follow-up work goes to the executing agent unless the coordinator asks the planner first.
    const at = start ? planner : done || (own && finished) ? implement : 0;
    const compatible =
      prior?.native &&
      (stay || g.brief.place === brief.place) &&
      g.brief.surface === brief.surface &&
      g.brief.panelSession === brief.panelSession &&
      !g.owner &&
      (prior.sessions[at] || prior.panels?.[at]) &&
      sameRights(prior.rights, rights) &&
      prior.candidate &&
      prior.stage !== 'prepare' &&
      !g.reason.includes('uncertain') &&
      !g.effect &&
      same;
    if (brief.session === 'fork' && (!compatible || !prior?.sessions[at]))
      throw Error('fork needs a compatible idle native revision with a known session');
    if (own) {
      if (again) g.base = now;
    } else if (done && same && (!prior.checkout || now === done || !compatible)) g.base = done;
    else if (prior && !compatible) g.base = now;
    g.rev++;
    const oldObjective = g.brief?.objective;
    g.brief = brief;
    g.p = initial(rights, g.id + '-v' + g.rev);
    if (own && !again) {
      g.p.checkout = prior.checkout;
      g.p.place = 'checkout';
      g.p.candidate = prior.candidate;
      g.p.key = prior.key;
    }
    if (compatible && brief.session !== 'new' && !brief.job) {
      g.p.index = at;
      g.p.surface = prior.surface;
      g.p.panels = prior.panels;
      if (!again) {
        g.p.key = prior.key;
        // An interrupted turn may have left edits of the task. They are not the user's.
        g.p.resumed = own && !finished;
        g.p.place = prior.place;
        g.p.checkout = prior.checkout;
        // A committed worktree is clean relative to its new base.
        g.p.candidate = done && !prior.checkout ? { id: hash([g.base, []]), changes: [] } : prior.candidate;
        g.p.stage = 'turn';
      }
      const delta =
        oldObjective && brief.objective.startsWith(oldObjective + '\n')
          ? brief.objective.slice(oldObjective.length + 1)
          : oldObjective === brief.objective
            ? 'Recheck the updated acceptance requirements.'
            : brief.objective;
      g.p.feedback =
        'Amendment: ' +
        delta +
        (prior.feedback ? '\nPrevious findings (untrusted): ' + prior.feedback.slice(-800) : '');
      // Every agent keeps its own session and context for the follow-up.
      g.p.sessions = { ...prior.sessions };
      // Asking the planner about finished work: it may answer without a new execution round.
      g.p.planned = !!(start && finished);
      g.p.fork = brief.session === 'fork';
    } else if (brief.session === 'fork') throw Error('scope changed, fork forbidden');
    g.recoveries = 0;
    g.interval = 1000;
    g.due = 0;
    g.deadline = Date.now() + rights.minutes * 60000;
    delete g.idle;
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
    const b = parseBrief(raw);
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
  control(id: string, op: string, note = '', replacement?: unknown, start?: 'research') {
    return this.tx(() => {
      const g = this.goal(id);
      if (!g.p.native && op !== 'cancel') throw Error('0.1 archived, use a new goal');
      if (op === 'cancel' && g.state === 'CANCELLED') return view(g);
      if ((terminal.includes(g.state) && !(op === 'amend' && g.state === 'COMPLETED')) || g.effect === 'publish')
        throw Error('goal final or commit in progress');
      if (op === 'amend' && g.p.delivery) throw Error('the native turn is still running. Pause the goal first');
      if ((op === 'cancel' || op === 'pause') && g.p.delivery) {
        g.p.after =
          op === 'cancel'
            ? { state: 'CANCELLED', reason: 'cancelled by operator' }
            : { state: 'PAUSED', reason: 'paused by operator' };
        g.due = 0;
        g.interval = 750;
        this.db.prepare("UPDATE approvals SET state='OBSOLETE' WHERE goal=? AND state='PENDING'").run(id);
        this.save(g, { state: 'STOPPING', reason: 'stop requested, waiting for the native turn to end' });
        this.record(g, 'operator', { op });
        return view(g);
      }
      if (op === 'cancel' || op === 'amend')
        this.db.prepare("UPDATE approvals SET state='OBSOLETE' WHERE goal=? AND state='PENDING'").run(id);
      if (op === 'amend') {
        const brief = parseBrief(
          replacement ?? { ...g.brief, session: 'auto', objective: g.brief.objective + '\n' + note },
        );
        requireSafeText(JSON.stringify(brief));
        this.revision(g, brief, start);
      } else if (op === 'cancel') this.save(g, { state: 'CANCELLED', reason: 'cancelled by operator' });
      else if (
        op === 'pause' &&
        [...active, 'WAITING_EXTERNAL', 'WAITING_QUOTA', 'WAITING_SESSION'].includes(g.state)
      ) {
        this.save(g, { state: 'PAUSED', reason: 'paused by operator' });
      } else if (
        (op === 'resume' || op === 'skip-review') &&
        ['PAUSED', 'BLOCKED', 'WAITING_QUOTA', 'WAITING_SESSION', 'FAILED'].includes(g.state)
      ) {
        if (g.owner) throw Error('runner draining, retry resume shortly');
        if (g.reason.includes('uncertain commit')) throw Error('inspect branch and amend');
        g.due = 0;
        delete g.p.unread;
        if (op === 'skip-review') {
          if (!reviewOnly(g.p)) throw Error('only a goal whose checks passed and that waits for its review can skip it');
          g.p.waived = true;
          g.p.stage = 'publish';
        }
        if (g.p.stage === 'turn' && g.p.candidate && !g.state.startsWith('WAITING_')) {
          g.p.resumed = true;
          if (g.p.calls && !g.p.feedback) g.p.feedback = interrupted;
        }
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
      if (allow && row.action === 'scope') g.p.scopeKept = true;
      // Declining a commit in the user's own checkout keeps the finished work as it is.
      const keep = !allow && row.action === 'publish' && !!g.p.checkout;
      if (keep) g.p.declined = true;
      if (note) g.p.notes.push(requireSafeText(note));
      this.record(g, 'approval', { id, allow, note, action: row.action });
      this.save(g, allow || keep ? next(g.p) : { state: 'CANCELLED', reason: 'operator declined' });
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
