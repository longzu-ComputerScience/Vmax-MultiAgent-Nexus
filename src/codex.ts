import { spawn } from 'node:child_process';
import { closeSync, createReadStream, existsSync, fstatSync, openSync, readdirSync, readSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { inside, redact, uuid, type Session } from './common.ts';
import { allowance, discover, killTree, userEnv, version, type Delivery, type Mark, type Request, type Snapshot, type Turn, type Usage, type Wait } from './provider.ts';

type Hooks = { event?: (method: string, params: any) => void; request?: (method: string, params: any) => Promise<object | undefined> };
// The user's own Codex configuration applies. Only the way of paying is fixed: the ChatGPT subscription.
export async function server(cwd: string, hooks: Hooks = {}) {
  const bin = discover('codex');
  const child = spawn(
    bin.path,
    ['app-server', '-c', 'forced_login_method="chatgpt"', '-c', 'model_provider="openai"', '-c', 'chatgpt_base_url="https://chatgpt.com/backend-api"'],
    { cwd, env: userEnv(), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] },
  );
  let n = 0,
    closed = false;
  const pending = new Map<number, (e: any) => void>();
  const send = (data: object) => void (closed || child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n'));
  const over = () => {
    closed = true;
    for (const f of pending.values()) f({ error: { message: 'app-server closed' } });
  };
  child.once('error', over);
  child.once('close', over);
  child.stdin.on('error', over);
  createInterface({ input: child.stdout }).on('line', (line) => {
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (m.method && m.id !== undefined)
      void (hooks.request?.(m.method, m.params) ?? Promise.resolve(undefined))
        .catch(() => undefined)
        .then((result) => send(result ? { id: m.id, result } : { id: m.id, error: { code: -32601, message: 'not supported by this client' } }));
    else if (m.method) hooks.event?.(m.method, m.params);
    else pending.get(m.id)?.(m);
  });
  const call = (method: string, params: object = {}) =>
    new Promise<any>((ok, bad) => {
      if (closed) return bad(Error('Codex app-server unavailable'));
      const id = ++n;
      const timer = setTimeout(() => pending.get(id)?.({ error: { message: 'timeout' } }), 60000);
      pending.set(id, (m) => {
        pending.delete(id);
        clearTimeout(timer);
        if (m.error) bad(Error(/active writer/i.test(m.error.message) ? 'active writer' : 'Codex ' + method + ': ' + String(m.error.message).slice(0, 300)));
        else ok(m.result);
      });
      send({ id, method, params });
    });
  const rpc = {
    pid: child.pid,
    at: Date.now(),
    call,
    hooks,
    get closed() {
      return closed;
    },
    // Ends the server but not what an agent started from it on purpose.
    close() {
      if (closed) return;
      child.stdin.end();
      setTimeout(() => child.kill(), 5000).unref();
    },
    kill() {
      killTree(child);
    },
  };
  try {
    await call('initialize', { clientInfo: { name: 'vmax-hub', version }, capabilities: { experimentalApi: true } });
    send({ method: 'initialized' });
  } catch (e) {
    rpc.kill();
    throw e;
  }
  return rpc;
}
export type Rpc = Awaited<ReturnType<typeof server>>;

export function quota(account: any, limits: any): Snapshot {
  const at = Date.now();
  if (account?.account?.type !== 'chatgpt')
    return { state: 'BLOCKED', at, reason: 'Codex is not signed in with a ChatGPT subscription' };
  const r = limits?.rateLimits;
  if (!r || typeof limits.ordinaryUsageAllowed !== 'boolean') return { state: 'BLOCKED', at, unread: true, reason: 'Codex quota not readable' };
  if (r.credits?.hasCredits || r.credits?.unlimited)
    return { state: 'BLOCKED', at, reason: 'Codex has usage credits. They can be spent when the quota is used up. Turn them off to stay on the subscription' };
  const windows = [r.primary, r.secondary]
    .filter((w) => w && Number.isFinite(w.usedPercent))
    .map((w) => ({ kind: w.windowDurationMins > 1440 ? 'weekly' : 'session', percent: w.usedPercent, reset: (w.resetsAt ?? 0) * 1000 }));
  return allowance(windows, !limits.ordinaryUsageAllowed || !!r.rateLimitReachedType || !!r.spendControlReached, r.planType ?? undefined);
}
export async function account() {
  const rpc = await server(homedir());
  try {
    const who = await rpc.call('account/read');
    return quota(who, who?.account?.type === 'chatgpt' ? await rpc.call('account/rateLimits/read') : null);
  } finally {
    rpc.close();
  }
}

// Sessions of the VS Code extension, from Codex's own index. Read-only.
export function rows(match: (cwd: string) => boolean) {
  const root = join(homedir(), '.codex');
  const file = (existsSync(root) ? readdirSync(root) : [])
    .filter((f) => /^state_\d+\.sqlite$/.test(f))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0];
  if (!file) return [];
  for (let tries = 0; ; tries++)
    try {
      const db = new DatabaseSync(join(root, file), { readOnly: true });
      try {
        return db
          .prepare("SELECT * FROM threads WHERE archived=0 AND source='vscode' ORDER BY updated_at DESC")
          .all()
          .map((v) => ({
            agent: 'codex' as const,
            session: String(v.id),
            name: v.title ? String(v.title).split('\n')[0].slice(0, 60) : undefined,
            cwd: String(v.cwd).replace(/^\\\\\?\\/, ''),
            updated: Number(v.updated_at) * 1000,
            model: v.model ?? undefined,
            effort: v.reasoning_effort ?? undefined,
            approval: v.approval_mode ?? undefined,
          }))
          .filter((v) => match(v.cwd));
      } finally {
        db.close();
      }
    } catch (e) {
      // Right after an app-server ended its index can be unreadable for a moment.
      if (tries > 3) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    }
}
type Start = { cwd: string; name: string; model?: string; effort?: string };
// Model, permissions, approval, tools and web search all come from the user's configuration and from
// whether they trust the folder, as for a session they start themselves.
export async function createThread(rpc: Rpc, { cwd, name, model, effort }: Start) {
  const { thread } = await rpc.call('thread/start', { cwd, ...(model ? { model } : {}), ...(effort ? { config: { model_reasoning_effort: effort } } : {}) });
  await rpc.call('thread/name/set', { threadId: uuid(thread.id), name: name.slice(0, 80) }).catch(() => {});
  // Without this a window that opens the session before its first turn starts it with the default model.
  if (model || effort) await rpc.call('thread/settings/update', { threadId: thread.id, ...named({ model, effort }) });
  return uuid(thread.id);
}
const named = (v: { model?: string; effort?: string }) => ({ ...(v.model ? { model: v.model } : {}), ...(v.effort ? { effort: v.effort } : {}) });
const input = (text: string) => [{ type: 'text', text, text_elements: [] }];
// The key is that of the message, or the turn itself when the window went on with an interrupted one.
const findTurn = (t: any, key: string) => t.turns.find((v: any) => v.id === key || v.items.some((i: any) => i.type === 'userMessage' && i.clientId === key));
async function recent(rpc: Rpc, threadId: string) {
  const { thread } = await rpc.call('thread/read', { threadId, includeTurns: false });
  const { data } = await rpc.call('thread/turns/list', { threadId, itemsView: 'full', limit: 5, sortDirection: 'desc', deferImages: true });
  return { ...thread, turns: data.reverse() };
}
const queued = async (rpc: Rpc, d: Delivery) =>
  (await rpc.call('thread/queue/list', { threadId: d.session })).data.find((q: any) => q.clientUserMessageId === d.key);
async function held(rpc: Rpc, threadId: string) {
  try {
    await rpc.call('thread/resume', { threadId, excludeTurns: true });
    return false;
  } catch (e) {
    if (e instanceof Error && e.message === 'active writer') return true;
    throw e;
  }
}
// Read from outside, a turn still running in a VS Code window also looks interrupted without
// completedAt (seen live on 0.180). It is over only when no window holds the session any more.
export async function turnOver(turn: any, window: () => Promise<boolean>) {
  if (turn.completedAt != null) return true;
  return typeof turn.status === 'string' && turn.status !== 'inProgress' && !(await window());
}
// Codex takes a message off its queue when the turn begins, but writes it into the turn only after it
// compacted a long history, 49 seconds in one real case. Until then the turn has no message of the user at all.
async function starting(rpc: Rpc, t: any, d: Delivery) {
  const turn = t.turns.at(-1);
  return (
    turn?.startedAt * 1000 > d.created - 1000 &&
    !turn.items.some((i: any) => i.type === 'userMessage') &&
    !(await turnOver(turn, () => held(rpc, d.session)))
  );
}
async function result(thread: any, turn: any): Promise<Turn> {
  const last = turn.items.findLast((i: any) => i.type === 'agentMessage');
  const { mark, ...counted } = await counters(thread, turn.id);
  return {
    report: redact(last?.text ?? ''),
    ...counted,
    ...(turn.status === 'interrupted' && mark ? { broken: mark } : {}),
    failure: turn.status === 'completed' ? undefined : 'Codex turn ' + turn.status + (turn.error?.message ? ': ' + turn.error.message : ''),
  };
}
// The turn with which the window went on after an interrupted one. Codex notes itself why a turn began, so
// a new message of the user is never taken for it. Null: something else came next. Undefined: nothing yet.
export function continued({ path, at }: Mark): string | null | undefined {
  try {
    const file = openSync(path, 'r');
    try {
      const rest = Buffer.alloc(Math.max(0, fstatSync(file).size - at));
      if (!rest.length) return;
      const text = rest.toString('utf8', 0, readSync(file, rest, 0, rest.length, at));
      for (const line of text.split('\n')) {
        if (!line.slice(0, 400).includes('"task_started"')) continue;
        const { payload: p } = JSON.parse(line);
        if (p.type !== 'task_started') continue;
        const from = p.turn_attribution;
        return from?.turn_trigger === 'resume_interrupted_task' && !from.parent_turn_id ? uuid(p.turn_id) : null;
      }
    } finally {
      closeSync(file);
    }
  } catch {
    // Not there or not written to its end yet.
  }
}
// Usage, model and effort of one turn, from the session file Codex writes itself. Also where the turn ends in it.
async function counters(thread: any, turnId: string) {
  let usage: Usage | null = null,
    model: string | undefined,
    effort: string | undefined,
    mark: Mark | undefined;
  try {
    const path = realpathSync(resolve(thread.path.replace(/^\\\\\?\\/, '')));
    if (!inside(join(homedir(), '.codex'), path)) return { usage };
    let active = false,
      total = '',
      at = 0,
      end = 0;
    for await (const line of createInterface({ input: createReadStream(path) })) {
      at += Buffer.byteLength(line) + 1;
      if (!/"(?:task_started|task_complete|turn_aborted|token_count|turn_context)"/.test(line.slice(0, 400))) continue;
      const { type, payload: p } = JSON.parse(line);
      if (type === 'turn_context' && p.turn_id === turnId) [model, effort] = [p.model, p.effort];
      if (p.type === 'task_started') active = p.turn_id === turnId;
      if (p.type === 'turn_aborted' && p.turn_id === turnId) end = at;
      if (p.type === 'task_complete') active = false;
      if (!active || p.type !== 'token_count' || !p.info) continue;
      const seen = JSON.stringify(p.info.total_token_usage);
      if (seen === total) continue;
      total = seen;
      const sum: Record<string, number> = { ...(usage as Record<string, number> | null) };
      for (const [k, v] of Object.entries(p.info.last_token_usage)) if (typeof v === 'number' && k !== 'total_tokens') sum[k] = (sum[k] ?? 0) + v;
      usage = sum as Usage;
    }
    mark = { path, at: end || at };
  } catch {
    // The answer counts, not its statistics.
  }
  return { usage, model, effort, mark };
}
// What Codex asks its client. Approvals go to the user as they are, nothing is decided here.
async function answer(r: Request, method: string, p: any): Promise<object | undefined> {
  if (method === 'item/tool/requestUserInput') {
    const { text = '' } = await r.ask({ question: true, what: p.questions.map((q: any) => q.question).join('\n'), detail: p.questions });
    return { answers: Object.fromEntries(p.questions.map((q: any) => [q.id, { answers: [text] }])) };
  }
  if (method === 'mcpServer/elicitation/request') {
    const { allow } = await r.ask({ what: 'an MCP server asks: ' + (p.message ?? p.serverName ?? ''), detail: p });
    return { action: allow ? 'accept' : 'decline', content: allow ? {} : null, _meta: null };
  }
  if (method === 'item/permissions/requestApproval') {
    const { allow, session } = await r.ask({ what: 'more permissions' + (p.reason ? ': ' + p.reason : ''), detail: p.permissions });
    return { permissions: allow ? p.permissions : {}, scope: allow && session ? 'session' : 'turn' };
  }
  if (!['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(method)) return;
  const { allow, session } = await r.ask({
    what: (p.command ? 'run ' + p.command : 'change files' + (p.grantRoot ? ' in ' + p.grantRoot : '')) + (p.reason ? ' (' + p.reason + ')' : ''),
    detail: { cwd: p.cwd, network: p.networkApprovalContext ?? undefined, permissions: p.additionalPermissions ?? undefined },
  });
  return { decision: !allow ? 'decline' : session ? 'acceptForSession' : 'accept' };
}

export type Attached = { session: Session; own: boolean; pid?: number; at?: number; run: (r: Request) => Promise<Turn | Wait>; close: () => void };
// A window that holds the session gets the message in the session's queue and runs it there, live. Without
// one Nexus runs the turn in the same session, with that session's own settings.
export function otherModel(start: { model?: string; effort?: string }, row?: { model: unknown; effort: unknown }) {
  if (!row || ((!start.model || start.model === row.model) && (!start.effort || start.effort === row.effort))) return;
  const names = (v: { model?: unknown; effort?: unknown }) => [v.model, v.effort].filter(Boolean).join(' ');
  return `the open Codex session uses ${names(row)}, the request names ${names(start)}. Change it in the panel, or cancel and send again without --model and --effort`;
}
export async function attach(session: Session | undefined, start: Start): Promise<Attached | Wait> {
  const hooks: Hooks = {},
    rpc = await server(start.cwd, hooks);
  try {
    const id = session?.id ?? (await createThread(rpc, start));
    const own = !session || !(await held(rpc, id));
    // The surface is what the user chose, never what happens to be open.
    const elsewhere: Wait | undefined = !session || own === (session.surface === 'background')
      ? undefined
      : own
        ? { wait: 'this Codex session is not open in VS Code', closed: true }
        : { wait: 'VS Code still holds this Codex session, and only the user can close its tab there', decide: true };
    if (elsewhere) {
      rpc.close();
      return elsewhere;
    }
    if (own && session && (await rpc.call('thread/queue/list', { threadId: id })).data.length) {
      rpc.close();
      return { wait: 'the Codex session still has queued messages. Open it in VS Code' };
    }
    // An open window runs its session with the session's own settings, which only the panel can change.
    const other = own ? undefined : otherModel(start, rows(() => true).find((v) => v.session === id));
    if (other) {
      rpc.close();
      return { wait: other };
    }
    const cwd = session?.cwd ?? start.cwd;
    return { session: { id, cwd, background: session ? session.background : true }, own, pid: own ? rpc.pid : undefined, at: rpc.at, run: (r) => (own ? runOwn(rpc, r) : runQueued(rpc, r)), close: () => rpc.close() };
  } catch (e) {
    rpc.close();
    throw e;
  }
}
async function runOwn(rpc: Rpc, r: Request) {
  const { session: threadId, key } = r.delivery;
  let turnId = '',
    done: any,
    count = 0;
  rpc.hooks.request = (method, p) => answer(r, method, p);
  rpc.hooks.event = (method, p) => {
    if (p?.threadId !== threadId) return;
    if (method === 'item/completed') r.progress('working', ++count);
    if (method === 'turn/completed' && (!turnId || p.turn.id === turnId)) done = p.turn;
  };
  const { turn } = await rpc.call('turn/start', {
    threadId,
    input: input(r.text),
    clientUserMessageId: key,
    ...named(r),
  });
  turnId = turn.id;
  while (!done) {
    if (r.signal.aborted) {
      await rpc.call('turn/interrupt', { threadId, turnId }).catch(() => {});
      rpc.kill();
      throw Error('stopped');
    }
    if (rpc.closed) throw Error('Codex app-server ended during the turn');
    await delay(200);
  }
  const t = await recent(rpc, threadId);
  return result(t, findTurn(t, key) ?? done);
}
export async function runQueued(rpc: Rpc, r: Request) {
  const { session: threadId, key } = r.delivery;
  await rpc.call('thread/queue/add', { threadId, input: input(r.text), clientUserMessageId: key });
  return watch(rpc, r);
}
async function watch(rpc: Rpc, r: Request): Promise<Turn | Wait> {
  const d = r.delivery;
  for (let missing = 0; ; await delay(950)) {
    if (r.signal.aborted) throw Error('stopped');
    const t = await recent(rpc, d.session),
      turn = findTurn(t, d.key);
    if (turn) {
      r.progress('working', turn.items.length);
      if (await turnOver(turn, () => held(rpc, d.session))) return result(t, turn);
      continue;
    }
    const item = await queued(rpc, d);
    if (item) {
      missing = 0;
      r.progress('waiting in the queue of the Codex panel. If it does not start by itself, press Steer on it there');
      if (Date.now() < d.expires) continue;
      await rpc.call('thread/queue/delete', { threadId: d.session, queuedSubmissionId: item.id });
      const now = await recent(rpc, d.session);
      if (!findTurn(now, d.key) && !(await starting(rpc, now, d))) return { wait: 'the open Codex window did not take the message. It is busy, closing or needs a reload' };
    } else if (await starting(rpc, t, d)) {
      missing = 0;
      r.progress('Codex is preparing the turn');
    } else if (Date.now() - (missing ||= Date.now()) > 15000) throw Error('the message is no longer in the Codex queue and no turn with it began');
  }
}
// After a lost runner: read what became of a delivery, never send it again.
export async function recover(r: Request, open = server): Promise<Turn | Wait | 'lost' | 'unsent'> {
  const d = r.delivery,
    rpc = await open(d.cwd);
  try {
    if (!d.own) return await watch(rpc, r);
    const t = await recent(rpc, d.session),
      turn = findTurn(t, d.key);
    return !turn ? 'unsent' : turn.status === 'completed' ? await result(t, turn) : 'lost';
  } finally {
    rpc.close();
  }
}
export async function settle(d: Delivery, open = server) {
  const rpc = await open(d.cwd);
  try {
    const item = await queued(rpc, d);
    if (item) await rpc.call('thread/queue/delete', { threadId: d.session, queuedSubmissionId: item.id });
    const t = await recent(rpc, d.session),
      turn = findTurn(t, d.key);
    if (!turn && !(await starting(rpc, t, d)))
      return item || d.own || Date.now() > d.expires + 15000
        ? { ended: true, unstarted: true, reason: 'removed before it started' }
        : { ended: false, reason: 'waiting for the Codex queue' };
    const end = turn && (d.own || (await turnOver(turn, () => held(rpc, d.session)))) && (await result(t, turn));
    return end
      ? { ended: true, reason: 'stopped', usage: end.usage, ...(end.failure ? {} : { turn: end }) }
      : { ended: false, reason: 'Codex is still working. Only its window can stop the turn: press Stop in the Codex panel' };
  } finally {
    rpc.close();
  }
}
