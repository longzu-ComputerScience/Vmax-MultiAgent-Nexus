import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import * as claude from './claude.ts';
import * as codex from './codex.ts';
import { agentName, message, randomId, type Agent, type Project, type Session } from './common.ts';
import { compose, context, route, startFolder } from './flow.ts';
import { changes, observe } from './git.ts';
import { gate, reap, type Answer, type Ask, type Request, type Turn, type Wait } from './provider.ts';
import { create, show } from './session.ts';
import { Store, active, waiting, where, type Goal, type Outcome } from './store.ts';

// The providers as the runner sees them. Tests replace them.
export type Ports = {
  gate: typeof gate;
  attach: (home: string, agent: Agent, session: Session | undefined, start: { cwd: string; name: string; model?: string; effort?: string; away?: number }) => Promise<codex.Attached | Wait>;
  recover: (r: Request) => Promise<Turn | Wait | 'lost' | 'unsent'>;
  settle: (home: string, d: Request['delivery']) => Promise<{ ended: boolean; reason: string; unstarted?: boolean; usage?: unknown; turn?: Turn }>;
  create: typeof create;
  show: typeof show;
};
export const live: Ports = {
  gate,
  attach: async (home, agent, session, start) => (agent === 'codex' ? codex.attach(session, start) : claude.attach(home, session, start.cwd, start.away)),
  recover: (r) => (r.delivery.agent === 'codex' ? codex.recover(r) : claude.recover(r)),
  settle: async (home, d) => {
    if (d.own && d.child && !reap(d.child)) return { ended: false, reason: 'the agent process is still being stopped' };
    return d.agent === 'codex' ? codex.settle(d) : claude.settle(home, d);
  },
  create,
  show,
};
const isWait = (v: object): v is Wait => 'wait' in v;
const interrupted = 'The previous attempt at this was interrupted. See what is already done, finish the rest and report the result.';

export async function run(s: Store, id: string, owner: string, ports: Ports = live) {
  const abort = new AbortController();
  // Every change is made to the current record, and only by the runner that owns it.
  const edit = <T>(fn: (g: Goal) => T): T =>
    s.tx(() => {
      const g = s.goal(id);
      if (g.owner !== owner) throw Error('superseded');
      const result = fn(g);
      s.save(g);
      return result;
    });
  const state = (out: Outcome) => edit((g) => (active.includes(g.state) ? s.save(g, out) : undefined));
  const later = (reason: string, free = false, decide = false) =>
    edit((g) => {
      if (!active.includes(g.state)) return;
      g.interval = Math.min(Math.max(4000, g.interval * 2), 60000);
      g.due = Date.now() + g.interval;
      Object.assign(g, { free, decide });
      s.save(g, { state: 'WAITING_SESSION', reason });
    });

  const start = s.goal(id);
  if (start.owner !== owner) return;
  const minutes = (g: Goal) => (g.spent + (g.delivery ? Date.now() - g.delivery.created : 0)) / 60000;
  const heartbeat = setInterval(() => {
    try {
      edit((g) => {
        g.pid = process.pid;
        g.heartbeat = Date.now();
        if (g.brief.budget.minutes && active.includes(g.state) && g.delivery && minutes(g) >= g.brief.budget.minutes) {
          Object.assign(g, { after: { state: 'PAUSED', reason: 'the time the user set is used up' }, due: 0 });
          s.save(g, { state: 'STOPPING', reason: 'the time the user set is used up, stopping the turn' });
        }
        if (!active.includes(g.state)) abort.abort();
      });
    } catch {
      abort.abort();
    }
  }, 750);
  try {
    if (start.state === 'STOPPING') return await stopping(s, edit, start, ports);
    while (!abort.signal.aborted) {
      const g = s.goal(id);
      if (!['QUEUED', 'RUNNING'].includes(g.state)) return;
      const project = s.project(g.project),
        agent = g.agent,
        name = agentName[agent],
        choice = g.brief[agent];
      const request = (text: string, d = g.delivery!): Request => ({
        home: s.home,
        delivery: d,
        text,
        model: choice.model,
        effort: choice.effort,
        signal: abort.signal,
        spawned: (pid) => edit((g) => void (pid && g.delivery && (g.delivery.child = { pid, at: Date.now() }))),
        heard: () => edit((g) => void (g.delivery && (g.delivery.heard = true))),
        ask: asker(s, id, agent, edit, abort.signal),
        progress: (stage, count = 0) => {
          const known = seen === stage + count;
          seen = stage + count;
          if (known || abort.signal.aborted) return;
          s.record(id, 'progress', { agent, stage, count });
          // An open question stays visible while other parts of the turn go on.
          edit((g) => void (active.includes(g.state) && !g.ask && g.reason !== stage && s.save(g, { state: 'RUNNING', reason: stage })));
        },
      });
      let seen = '';

      let result: Turn | Wait | 'lost' | 'unsent';
      if (g.delivery) {
        // A runner was lost. The delivery is looked up, never repeated.
        if (g.delivery.own && g.delivery.child && !reap(g.delivery.child)) return later('the agent process of a lost runner is still running');
        result = await ports.recover(request(''));
        if (typeof result === 'string') {
          const text = result === 'lost' ? interrupted : undefined;
          const again = edit((g) => {
            s.close(g, result === 'lost' ? 'LOST' : 'REFUSED');
            if (text) {
              g.told[agent] = true;
              g.message = [text, g.message].filter(Boolean).join('\n\n');
              if (++g.recoveries > 2) s.save(g, { state: 'BLOCKED', reason: 'the runner was lost three times in this turn. Look at the session, then resume' });
            } else g.turns--;
            return g.recoveries <= 2;
          });
          if (!again) return;
          continue;
        }
      } else {
        const { turns, minutes: time } = g.brief.budget;
        if ((turns && g.turns >= turns) || (time && minutes(g) >= time))
          return state({ state: 'PAUSED', reason: 'the budget the user set is used up. Raise it with reply --turns or --minutes' });
        const said = g.said?.at,
          placed = await place(s, edit, g, project, ports);
        if (typeof placed === 'string') return later(placed);
        const taken = () => placed && s.taken(id, placed.id);
        const queue = () => later('another goal is using this ' + name + ' session. This one follows by itself', agent === 'claude');
        if (taken()) return queue();
        const folder = placed?.cwd ?? startFolder(g, project);
        const at = await ports.attach(s.home, agent, placed, {
          cwd: folder,
          name: '[Vmax] ' + g.brief.text.split('\n')[0].slice(0, 60),
          model: choice.model,
          effort: choice.effort,
          away: placed && s.away(placed.id),
        });
        if (isWait(at)) {
          // The user works in VS Code, so the tab is opened again, once. The work never goes on elsewhere instead.
          const known = at.closed && placed?.surface;
          // It can take a moment until a tab that was just opened is ready. Only then it is a question for the user.
          if (!known || !edit(once)) return later(at.wait, at.free, at.decide || (at.closed && (!known || g.interval > 0)));
          state({ state: 'QUEUED', reason: 'opening the session in VS Code' });
          const failed = await ports.show(s, agent, placed!).then(() => '', message);
          if (failed) return later(failed, false, true);
          continue;
        }
        try {
          const before = g.seen ?? (await observe(project.repo));
          const surface = at.own ? 'background' : 'panel',
            session = { ...at.session, surface } as Session,
            text = compose(g, project, session.cwd),
            now = Date.now();
          const delivery = {
            key: randomUUID(),
            nonce: randomUUID(),
            attempt: randomId(),
            agent,
            session: session.id,
            cwd: session.cwd,
            created: now,
            expires: now + (agent === 'codex' ? 300000 : 45000),
            ...(at.own ? { own: true } : {}),
            ...(at.pid ? { child: { pid: at.pid, at: at.at! } } : {}),
          };
          // Written down before anything is sent, so a crash can never lead to a second delivery.
          const sent = edit((g) => {
            if (!active.includes(g.state)) throw Error('superseded');
            // Something was said while the session was being opened. It is read again and goes along.
            if (g.said?.at !== said) return 'changed';
            if (taken()) return 'taken';
            const known = g.message?.length ?? 0;
            s.db
              .prepare("INSERT INTO runs(id,goal,provider,surface,session,cwd,delivery,started,state,model,effort,promptChars,hubChars) VALUES(?,?,?,?,?,?,?,?,'RUNNING',?,?,?,?)")
              .run(delivery.attempt, id, agent, surface, session.id, session.cwd, delivery.key, now, choice.model ?? null, choice.effort ?? null,
                text.length, text.length - known - (g.told[agent] ? 0 : g.brief.text.length + (context(g)?.length ?? 0)));
            Object.assign(g, { delivery, seen: before });
            g.sessions[agent] = session;
            g.turns++;
            delete g.opening;
            delete g.broken;
            if (!session.background) s.bind(g.project, agent, session);
            s.save(g, { state: 'RUNNING', reason: 'sent to ' + name + ' ' + where[surface] });
            return 'sent';
          });
          if (sent === 'changed') continue;
          if (sent === 'taken') return queue();
          result = await at.run(request(text, delivery));
        } finally {
          at.close();
        }
      }
      if (typeof result === 'string') continue;
      if (isWait(result)) {
        // Nothing reached the model.
        const d = edit((g) => {
          g.turns--;
          return s.close(g, 'REFUSED');
        });
        if (agent === 'claude' && !d.own) claude.finish(s.home, d);
        return later(result.wait, result.free, result.decide);
      }
      await finished(s, edit, id, project, result, ports);
    }
  } catch (e) {
    try {
      edit((g) => {
        if (!active.includes(g.state)) return;
        const out = { state: 'BLOCKED', reason: message(e) };
        delete g.ask;
        if (!g.delivery) return s.save(g, out);
        // It is not known whether the turn still runs. It is stopped before anything else happens.
        Object.assign(g, { after: out, due: 0 });
        s.save(g, { state: 'STOPPING', reason: 'stopping the turn: ' + out.reason });
      });
    } catch {
      // Another runner has taken over.
    }
  } finally {
    clearInterval(heartbeat);
    try {
      edit((g) => void Object.assign(g, { owner: null, pid: null }));
    } catch {
      // Another runner has taken over.
    }
  }
}
type Edit = <T>(fn: (g: Goal) => T) => T;
// Opening a window is written down first. A crash must never open a second one.
const once = (g: Goal) => !g.opening && (g.opening = true);
// The session of this turn, and where it works. Undefined: a new one without a window.
async function place(s: Store, edit: Edit, g: Goal, project: Project, ports: Ports): Promise<Session | string | undefined> {
  const agent = g.agent,
    known = g.sessions[agent];
  if (!known) {
    if (g.brief[agent].session !== 'new') return;
    if (!edit(once)) return 'a new ' + agentName[agent] + ' session was opened but not identified. See sessions, then reply --session ID';
    try {
      const made: Session = { ...(await ports.create(s, project, agent, g.brief[agent], startFolder(g, project))), surface: 'panel' };
      edit((g) => {
        g.sessions[agent] = made;
        s.set('surface-' + made.id, 'panel');
        s.bind(project.id, agent, made);
      });
      return made;
    } catch (e) {
      return message(e);
    }
  }
  const surface = s.surface(known.id) ?? (known.background ? 'background' : undefined);
  if (surface !== known.surface) edit((g) => void (g.sessions[agent] = { ...known, surface }));
  return { ...known, surface };
}
// The running turn was stopped to say something else right away or to go on elsewhere, not to end the work.
const cutIn = (g: Goal) => g.state === 'STOPPING' && g.after?.state === 'QUEUED';
// What the agent never got goes along, what it was working on it knows.
function follow(g: Goal, unstarted: boolean): Outcome {
  const { to, text } = g.next ?? { to: g.agent, text: unstarted ? '' : interrupted },
    out = g.after!;
  g.message = [unstarted && to === g.agent && g.message, text].filter(Boolean).join('\n\n');
  if (!unstarted) g.told[g.agent] = true;
  if (to !== g.agent) g.returns = false;
  Object.assign(g, { agent: to, due: 0, interval: 0, recoveries: 0 });
  delete g.next;
  delete g.after;
  return out;
}
async function finished(s: Store, edit: Edit, id: string, project: Project, result: Turn, ports: Ports) {
  const g = s.goal(id);
  const seen = g.seen && (await changes(project.repo, g.seen, await observe(project.repo)).catch(() => undefined));
  // A turn that ended because the quota ran out is continued when there is quota again.
  const quota = result.failure ? await ports.gate(g.agent) : undefined;
  if (quota) s.set('quota-' + g.agent, JSON.stringify(quota));
  const d = edit((g) => {
    // The raw answer is stored whatever it looks like.
    const d = s.close(g, !result.failure ? 'RETURNED' : result.unsent ? 'REFUSED' : 'FAILED', result);
    g.changes = seen;
    g.recoveries = g.interval = 0;
    delete g.ask;
    const cut = cutIn(g);
    if (!active.includes(g.state) && !cut) return d;
    // A turn that was done before the stop reached it counts, the new message follows it.
    if (cut && !result.failure) delete g.after;
    if (!result.failure) s.save(g, route(g, result.report));
    else if (cut) s.save(g, follow(g, !!result.unsent));
    else {
      if (!result.unsent) {
        g.told[g.agent] = true;
        g.message = interrupted;
      }
      if (result.report) g.answers[g.agent] = result.report;
      const out = quota?.state === 'WAITING_QUOTA' && !quota.unread;
      if (out) g.due = quota.reset ?? 0;
      if (!out && result.broken && !d.own) g.broken = { ...result.broken, delivery: d };
      const hint = g.broken ? '. If the user goes on with it in the Codex panel, Nexus follows by itself. Otherwise resume continues in the same session' : '. Resume continues in the same session';
      s.save(g, out ? { state: 'WAITING_QUOTA', reason: quota.reason } : { state: 'BLOCKED', reason: result.failure + hint });
    }
    return d;
  });
  if (d.agent === 'claude' && !d.own) claude.finish(s.home, d);
}
async function stopping(s: Store, edit: Edit, start: Goal, ports: Ports) {
  const d = start.delivery;
  const result = d ? await ports.settle(s.home, d).catch((e) => ({ ended: false, reason: message(e) }) as Awaited<ReturnType<Ports['settle']>>) : { ended: true, reason: 'stopped' };
  // Nobody asked for this stop, Nexus only lost sight of the turn. It was done by itself, so its answer counts.
  const done = result.turn && edit((g) => {
    if (g.state !== 'STOPPING' || g.after?.state !== 'BLOCKED') return false;
    delete g.after;
    s.save(g, { state: 'RUNNING', reason: 'the turn was done after all' });
    return true;
  });
  if (done) return finished(s, edit, start.id, s.project(start.project), result.turn!, ports);
  edit((g) => {
    if (g.state !== 'STOPPING') return;
    const cut = cutIn(g),
      unstarted = !g.delivery || !!result.unstarted;
    if (!result.ended) {
      g.interval = Math.min(Math.max(1500, g.interval * 2), cut ? 5000 : 60000);
      g.due = Date.now() + g.interval;
      return s.save(g, g.reason === result.reason ? undefined : { state: 'STOPPING', reason: result.reason });
    }
    if (g.delivery) {
      s.close(g, result.unstarted ? 'REFUSED' : 'STOPPED', { usage: result.usage });
      if (result.unstarted) g.turns--;
      else {
        g.told[g.agent] = true;
        g.message = interrupted;
      }
      if (d!.agent === 'claude' && !d!.own) claude.finish(s.home, d!);
    }
    if (cut) return s.save(g, follow(g, unstarted));
    const after = g.after ?? { state: 'BLOCKED', reason: 'the turn was stopped' };
    delete g.after;
    s.save(g, after);
  });
}
// One question at a time is shown. The agent waits for the answer as it would in its own window.
function asker(s: Store, id: string, agent: Agent, edit: Edit, signal: AbortSignal): Request['ask'] {
  let line: Promise<unknown> = Promise.resolve();
  const one = async (question: Omit<Ask, 'id' | 'agent'>): Promise<Answer> => {
    const ask = { id: randomId(), agent, ...question };
    edit((g) => {
      if (!active.includes(g.state)) return;
      g.ask = ask;
      s.save(g, { state: 'NEEDS_APPROVAL', reason: agentName[agent] + (ask.question ? ' asks: ' : ' wants to ') + ask.what });
    });
    for (;;) {
      if (signal.aborted) throw Error('stopped');
      const answer = JSON.parse(s.meta('answer-' + id) || 'null');
      if (answer?.id === ask.id) {
        s.set('answer-' + id, '');
        return answer;
      }
      await delay(300);
    }
  };
  return (question) => {
    const mine = line.then(() => one(question));
    line = mine.catch(() => {});
    return mine;
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run(new Store(), process.argv[2], process.argv[3]);
