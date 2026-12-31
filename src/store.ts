import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { mailbox } from './bridge.ts';
import { agentName, folder, hash, inside, randomId, redact, same, type Agent, type Brief, type Budget, type Choice, type Project, type Session, type Surface } from './common.ts';
import { enclosing, repositories, type Changes, type Seen } from './git.ts';
import { migrate } from './migrate.ts';
import type { Answer, Ask, Delivery, Mark } from './provider.ts';

export type Outcome = { state: string; reason: string };
export interface Goal {
  id: string;
  project: string;
  created: number;
  updated: number;
  state: string;
  reason: string;
  brief: Brief;
  // Whose turn it is, what is said next, and what each agent already knows and answered.
  agent: Agent;
  message?: string;
  told: Partial<Record<Agent, boolean>>;
  returns: boolean;
  sessions: Partial<Record<Agent, Session>>;
  answers: Partial<Record<Agent, string>>;
  // Said while a turn was running. It goes out when that turn ends.
  next?: { to: Agent; text: string };
  turns: number;
  spent: number;
  opening?: boolean;
  delivery?: Delivery;
  // A turn that was interrupted in the Codex panel. The user can go on with it there, see the daemon.
  broken?: Mark & { delivery: Delivery };
  ask?: Ask;
  // Where to go once the native turn is confirmed stopped.
  after?: Outcome;
  seen?: Seen;
  changes?: Changes;
  cwd?: string;
  // What Hub 0.7 and older recorded about finished work.
  legacy?: Record<string, unknown>;
  said?: { hash: string; at: number };
  recoveries: number;
  due: number;
  interval: number;
  // It waits for a Claude window that can take a message, see the daemon.
  free?: boolean;
  // It waits for a decision of the user, see the runner.
  decide?: boolean;
  owner: string | null;
  pid: number | null;
  heartbeat: number;
}
export const active = ['QUEUED', 'RUNNING', 'NEEDS_APPROVAL'];
export const waiting = ['WAITING_QUOTA', 'WAITING_SESSION'];
const again = 15 * 60000;
export const where = { panel: 'in VS Code', background: 'in the background' };

export function view(g: Goal) {
  return {
    id: g.id,
    project: g.project,
    to: g.brief.to,
    state: g.state,
    reason: g.reason,
    agent: g.agent,
    // Where the session works. Only the user changes it. A turn of an earlier version has it in its delivery only.
    surface: g.sessions[g.agent]?.surface ?? (g.delivery && (g.delivery.own ? 'background' : 'panel')),
    decide:
      g.decide && g.state === 'WAITING_SESSION'
        ? 'Ask the user, Nexus never changes this by itself: surface ' + g.id + ' background (same session, no window) or surface ' + g.id + ' panel (opens it in VS Code)'
        : undefined,
    ask: g.ask && { from: g.ask.agent, what: g.ask.what, question: g.ask.question, detail: g.ask.detail },
    sessions: Object.fromEntries(Object.entries(g.sessions).map(([k, v]) => [k, v.id])),
    turns: g.turns,
    updated: g.updated,
    due: waiting.includes(g.state) && g.due ? g.due : undefined,
  };
}

export class Store {
  db: DatabaseSync;
  home: string;
  constructor(location = process.env.VMAX_HUB_HOME ?? join(homedir(), '.vmax-hub')) {
    mkdirSync(resolve(location), { recursive: true });
    this.home = folder(resolve(location));
    this.db = new DatabaseSync(join(this.home, 'hub.db'));
    this.db.exec('PRAGMA busy_timeout=5000');
    migrate(this.db, this.home, (fn) => this.tx(fn));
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

  projects() {
    return this.db.prepare('SELECT * FROM projects ORDER BY id').all().map((r) => this.row(r));
  }
  private row(r: Record<string, unknown>): Project {
    return { id: String(r.id), repo: String(r.repo), ...(r.workspace ? { workspace: String(r.workspace) } : {}) };
  }
  project(id: string) {
    const row = this.db.prepare('SELECT * FROM projects WHERE id=?').get(id);
    if (!row) throw Error('unknown project ' + id);
    return this.row(row);
  }
  // A project only says which folder the work is about and where the user works. It grants nothing.
  locate(path: string, workspace?: string, name?: string): Project {
    const start = folder(path),
      outer = enclosing(start),
      nested = outer === start ? [] : repositories(start),
      // The folder itself, the one repository in it, or the one it is a part of.
      repo = nested.length === 1 ? nested[0] : (outer ?? start),
      wide = workspace ? folder(workspace) : same(start, repo) ? undefined : start;
    const known = this.projects().find((p) => same(p.repo, repo));
    if (known && name && known.id !== name) throw Error(repo + ' is already project ' + known.id);
    if (known) {
      if (wide && !same(wide, known.workspace ?? '')) this.db.prepare('UPDATE projects SET workspace=? WHERE id=?').run(wide, known.id);
      return this.project(known.id);
    }
    const base = name ?? (basename(repo).replace(/[^\w.-]+/g, '-') || 'project');
    if (name && this.projects().some((p) => p.id === name)) throw Error('project ' + name + ' is another folder');
    let id = base;
    for (let i = 2; this.db.prepare('SELECT 1 FROM projects WHERE id=?').get(id); i++) id = base + '-' + i;
    this.db.prepare('INSERT INTO projects(id,repo,workspace) VALUES(?,?,?)').run(id, repo, wide ?? null);
    return this.project(id);
  }
  // A registered name, or any folder, which is registered on first use.
  find(key: string) {
    return this.projects().find((p) => p.id === key) ?? (/[\\/]/.test(key) ? this.locate(key) : this.project(key));
  }
  // The session an agent used last in a project. The next task continues there.
  binding(project: string, agent: Agent): Session | undefined {
    const row = this.db.prepare('SELECT session,cwd FROM bindings WHERE project=? AND agent=?').get(project, agent);
    return row && { id: String(row.session), cwd: String(row.cwd) };
  }
  bind(project: string, agent: Agent, session: Session) {
    this.db.prepare('INSERT OR REPLACE INTO bindings(project,agent,session,cwd,used) VALUES(?,?,?,?,?)').run(project, agent, session.id, session.cwd, Date.now());
  }

  // Another goal has a turn in this session.
  taken(id: string, session: string) {
    return !!this.db.prepare("SELECT 1 FROM goals WHERE id<>? AND json_extract(data,'$.delivery.session')=?").get(id, session);
  }
  // When the last turn without a window ended in this session. One without any answer left nothing new behind.
  away(session: string) {
    return Number(this.db.prepare("SELECT max(ended) at FROM runs WHERE session=? AND surface='background' AND state<>'REFUSED'").get(session)?.at ?? 0);
  }
  // Where a session works: what the user chose, else where it worked last. Unknown for one Nexus never used.
  surface(session: string) {
    const last = this.db.prepare("SELECT surface FROM runs WHERE session=? AND state<>'REFUSED' ORDER BY started DESC,rowid DESC LIMIT 1").get(session);
    // Earlier versions had another word for the background.
    return (this.meta('surface-' + session) ?? (last && (last.surface === 'panel' ? 'panel' : 'background'))) as Surface | undefined;
  }
  // The goal that works in this session, or did last.
  using(session: string) {
    const row = this.db
      .prepare("SELECT data FROM goals WHERE json_extract(data,'$.sessions.'||json_extract(data,'$.agent')||'.id')=? ORDER BY state IN ('COMPLETED','CANCELLED'),updated DESC LIMIT 1")
      .get(session);
    return row && (JSON.parse(String(row.data)) as Goal);
  }
  // The user moves a session. A turn that runs on the other side is stopped, then the work goes on.
  move(session: string, to: Surface, id?: string) {
    return this.tx(() => {
      this.set('surface-' + session, to);
      if (!id) return;
      const g = this.goal(id),
        at = g.sessions[g.agent];
      if (at?.id !== session) throw Error('the goal has gone on to another session. Try again');
      at.surface = to;
      this.record(id, 'surface', { session, to });
      if (g.delivery && !!g.delivery.own !== (to === 'background') && active.includes(g.state)) {
        delete g.ask;
        Object.assign(g, { after: { state: 'QUEUED', reason: 'stopped, goes on ' + where[to] }, due: 0, interval: 0 });
        this.save(g, { state: 'STOPPING', reason: 'stopping the turn ' + where[to === 'panel' ? 'background' : 'panel'] + ', then it goes on ' + where[to] });
      } else if (g.state === 'WAITING_SESSION') this.queue(g, 'goes on ' + where[to]);
      else this.save(g);
      return view(g);
    });
  }
  goal(id: string) {
    const row = this.db.prepare('SELECT data FROM goals WHERE id=?').get(id);
    if (!row) throw Error('unknown goal ' + id);
    return JSON.parse(String(row.data)) as Goal;
  }
  list(limit = 20) {
    return this.db.prepare('SELECT data FROM goals ORDER BY updated DESC LIMIT ?').all(limit).map((r) => JSON.parse(String(r.data)) as Goal);
  }
  record(goal: string, kind: string, data: unknown) {
    this.db.prepare('INSERT INTO events(goal,ts,kind,data) VALUES(?,?,?,?)').run(goal, Date.now(), kind, JSON.stringify(data));
  }
  save(g: Goal, out?: Outcome) {
    if (out) {
      Object.assign(g, { updated: Date.now(), state: out.state, reason: out.reason });
      this.record(g.id, 'state', out);
    }
    this.db.prepare('UPDATE goals SET data=?,state=?,updated=? WHERE id=?').run(JSON.stringify(g), g.state, g.updated, g.id);
  }
  send(project: string, brief: Brief, sessions: Goal['sessions'], key?: string) {
    // The database never holds a credential, so a text with one is refused before anything is stored.
    if (redact(JSON.stringify(brief)) !== JSON.stringify(brief)) throw Error('the text contains a credential. Remove it, the agent can read it from its own place');
    const request = hash([project, brief]);
    return this.tx(() => {
      const old = key
        ? this.db.prepare('SELECT id,request FROM goals WHERE idem=?').get(key)
        : this.db.prepare('SELECT id,request FROM goals WHERE request=? ORDER BY rowid DESC LIMIT 1').get(request);
      if (old) {
        if (old.request !== request) throw Error('this key was used for another request');
        const g = this.goal(String(old.id));
        // The same request sent again after a lost connection is the same goal.
        if (key || !['COMPLETED', 'CANCELLED'].includes(g.state) || Date.now() - g.created < again)
          return { ...view(g), duplicate: 'already received, nothing was sent again' + (key ? '' : '. Add --key NEW to run it once more') };
      }
      const now = Date.now();
      const g: Goal = {
        id: randomId(),
        project,
        created: now,
        updated: now,
        state: 'QUEUED',
        reason: 'received',
        brief,
        agent: brief.to === 'codex' ? 'codex' : 'claude',
        told: {},
        returns: false,
        sessions,
        answers: {},
        turns: 0,
        spent: 0,
        recoveries: 0,
        due: 0,
        interval: 0,
        owner: null,
        pid: null,
        heartbeat: 0,
      };
      this.db.prepare('INSERT INTO goals(id,idem,request) VALUES(?,?,?)').run(g.id, key ?? 'auto-' + g.id, request);
      this.record(g.id, 'request', brief);
      this.save(g, { state: 'QUEUED', reason: 'received' });
      return view(g);
    });
  }
  // Follow-up work, an answer to a question, or passing the last answer on to the other agent. During a
  // turn it waits for the end of that turn. With `now` the turn is stopped and it goes out right away.
  reply(id: string, text: string, to?: Agent, set: { choice?: Choice; session?: Session; budget?: Budget; key?: string; now?: boolean } = {}) {
    if (redact(text) !== text) throw Error('the text contains a credential. Remove it, the agent can read it from its own place');
    return this.tx(() => {
      const g = this.goal(id),
        now = Date.now(),
        target = to ?? g.agent;
      const said = hash([text, to ?? null, set.key ?? null, !!set.now]);
      if (g.said?.hash === said && now - g.said.at < again) return { ...view(g), duplicate: 'already received, nothing was sent again. Add --key NEW to say it once more' };
      if (g.ask?.question && !set.now) return this.settleAsk(g, { allow: true, text });
      const stopping = g.state === 'STOPPING' && g.after?.state === 'QUEUED';
      if (g.state === 'STOPPING' && !stopping) throw Error('the native turn is still being stopped. Try again when it has ended');
      Object.assign(g.brief.budget, set.budget);
      if (set.session) {
        if (set.session.id !== g.sessions[target]?.id) delete g.told[target];
        g.sessions[target] = set.session;
        delete g.opening;
      }
      if (set.choice) {
        g.brief[target] = { ...g.brief[target], ...set.choice };
        if (['new', 'background'].includes(set.choice.session ?? '')) {
          delete g.sessions[target];
          delete g.told[target];
          delete g.opening;
        }
      }
      const answer = target !== g.agent && g.answers[g.agent];
      if (!text && (set.now && g.delivery ? !g.next : !answer && !g.message && !set.session && !set.choice && !set.budget)) throw Error('nothing to say. Give --text or --file');
      g.said = { hash: said, at: now };
      const held = [g.agent, target].includes('claude') && g.sessions.claude?.id;
      if (set.now && held) mailbox(this.home).interrupt(held, now);
      this.record(id, 'reply', { to: target, text, ...(set.now ? { now: true } : {}) });
      if (g.delivery) {
        // The same text can be waiting already, when the user decides that it cannot wait.
        const waits = set.now && text && g.next?.text.endsWith(text);
        g.next = { to: text ? target : (to ?? g.next?.to ?? target), text: [g.next?.text, !waits && text].filter(Boolean).join('\n\n') };
        if (set.now || stopping) {
          delete g.ask;
          Object.assign(g, { after: { state: 'QUEUED', reason: 'stopped, the new message follows' }, due: 0, interval: 0 });
          this.save(g, { state: 'STOPPING', reason: 'stopping ' + agentName[g.agent] + ' to send the new message' });
          return { ...view(g), interrupted: agentName[g.next.to] + ' gets this as soon as the running turn is stopped' };
        }
        // The running turn is not disturbed.
        this.save(g);
        return { ...view(g), queued: agentName[g.next.to] + ' gets this when the running turn ends' };
      }
      delete g.broken;
      g.message = [target === g.agent ? g.message : answer && 'From ' + agentName[g.agent] + ':\n' + answer, text].filter(Boolean).join('\n\n');
      g.agent = target;
      return this.queue(g, 'received');
    });
  }
  private queue(g: Goal, reason: string) {
    // A closed tab is opened once more. A new session is not, it could be there already.
    if (g.sessions[g.agent]) delete g.opening;
    g.due = g.interval = g.recoveries = 0;
    this.save(g, { state: 'QUEUED', reason });
    return view(g);
  }
  private settleAsk(g: Goal, answer: Answer) {
    this.set('answer-' + g.id, JSON.stringify({ id: g.ask!.id, ...answer }));
    this.record(g.id, 'answer', { what: g.ask!.what, ...answer });
    delete g.ask;
    this.save(g, { state: 'RUNNING', reason: 'answered, the agent goes on' });
    return view(g);
  }
  answer(id: string, answer: Answer) {
    return this.tx(() => {
      const g = this.goal(id);
      if (!g.ask) throw Error('nothing to approve here');
      return this.settleAsk(g, answer);
    });
  }
  resume(id: string) {
    return this.tx(() => {
      const g = this.goal(id);
      if (!['PAUSED', 'BLOCKED', ...waiting].includes(g.state)) throw Error('only a paused, blocked or waiting goal is resumed. For more work use reply');
      return this.queue(g, 'resumed');
    });
  }
  // Force is for a native turn whose end can never be observed, for example after its history was removed.
  stop(id: string, op: 'pause' | 'cancel', force = false) {
    return this.tx(() => {
      const g = this.goal(id),
        after = op === 'cancel' ? { state: 'CANCELLED', reason: 'cancelled' } : { state: 'PAUSED', reason: 'paused' };
      if (g.state === after.state) return view(g);
      if (op === 'pause' && ![...active, ...waiting].includes(g.state)) throw Error('nothing is running');
      this.record(id, 'operator', { op, force });
      delete g.ask;
      if (g.delivery && !force) {
        Object.assign(g, { after, due: 0, interval: 0 });
        this.save(g, { state: 'STOPPING', reason: 'waiting for the native turn to end' });
      } else {
        if (g.delivery) this.close(g, 'STOPPED');
        this.save(g, after);
      }
      return view(g);
    });
  }
  // The window went on with the interrupted turn by itself. Nothing is sent, that turn is followed like any other.
  // The records know a native turn only once, so its answer can never be passed on twice.
  adopt(g: Goal, turn: string) {
    const { delivery: old } = g.broken!,
      now = Date.now(),
      delivery = { ...old, key: turn, attempt: randomId(), created: now, expires: now + 300000 };
    delete g.broken;
    const { changes } = this.db
      .prepare(
        "INSERT OR IGNORE INTO runs(id,goal,provider,surface,session,cwd,delivery,started,state,model,effort,promptChars,hubChars) SELECT ?,goal,provider,surface,session,cwd,?,?,'RUNNING',model,effort,0,0 FROM runs WHERE id=?",
      )
      .run(delivery.attempt, turn, now, old.attempt);
    if (changes) Object.assign(g, { delivery, due: 0, interval: 0 });
    this.save(g, changes ? { state: 'RUNNING', reason: 'the turn goes on in the Codex panel' } : undefined);
    return !!changes;
  }
  // The end of one turn in the records. The session and what was said stay with the goal.
  close(g: Goal, state: string, more: { usage?: unknown; model?: string; effort?: string; report?: string } = {}) {
    const d = g.delivery!;
    g.spent += Date.now() - d.created;
    this.db
      .prepare('UPDATE runs SET state=?,ended=?,usage=?,model=coalesce(?,model),effort=coalesce(?,effort),report=? WHERE id=?')
      .run(state, Date.now(), more.usage ? JSON.stringify(more.usage) : null, more.model ?? null, more.effort ?? null, more.report ?? null, d.attempt);
    delete g.delivery;
    return d;
  }
}
// Sessions that can belong to a project: open in it, around it, or where the user works.
export const related = (p: Project) => (cwd: string) =>
  [p.repo, p.workspace].some((dir) => dir && (same(dir, cwd) || inside(dir, cwd))) || inside(cwd, p.repo);
