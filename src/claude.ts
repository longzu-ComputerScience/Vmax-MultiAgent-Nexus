import { execFile, spawn } from 'node:child_process';
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { isUuid, redact, type Session } from './common.ts';
import { agents, mailbox, windows } from './bridge.ts';
import type { Attached } from './codex.ts';
import { allowance, discover, killTree, userEnv, type Delivery, type Request, type Snapshot, type Turn, type Usage, type Wait } from './provider.ts';

const stdio = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'];
const user = (text: string) => ({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: '' });
type Lines = { cwd: string; args: string[]; first: object; signal?: AbortSignal; spawned?: (pid?: number) => void };
// One Claude process: a line in, events out, until it reports a result.
async function talk({ cwd, args, first, signal, spawned }: Lines, on: (e: any, send: (data: object) => void) => void) {
  signal?.throwIfAborted();
  const child = spawn(discover('claude').path, [...stdio, ...args], { cwd, env: userEnv(), windowsHide: true, stdio: 'pipe' });
  spawned?.(child.pid);
  let failure = '',
    errors = '';
  const stop = () => {
    failure ||= 'stopped';
    killTree(child);
  };
  signal?.addEventListener('abort', stop, { once: true });
  child.stdin.on('error', () => {});
  child.stderr.on('data', (d) => (errors = (errors + d).slice(-400)));
  const send = (data: object) => void child.stdin.write(JSON.stringify(data) + '\n');
  createInterface({ input: child.stdout }).on('line', (line) => {
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      return;
    }
    try {
      on(e, send);
    } catch (error) {
      failure ||= error instanceof Error ? error.message : 'unexpected Claude event';
      killTree(child);
    }
    if (e.type === 'result') child.stdin.end();
  });
  send(first);
  const code = await new Promise<number | null>((done) => {
    child.once('error', () => done(null));
    child.once('close', done);
  });
  signal?.removeEventListener('abort', stop);
  return failure || (code ? 'Claude exit ' + code + (errors.trim() ? ': ' + errors.trim() : '') : '');
}
export function quota(login: any, report: any): Snapshot {
  const at = Date.now();
  if (login && (login.loggedIn !== true || login.authMethod !== 'claude.ai' || login.apiProvider !== 'firstParty'))
    return { state: 'BLOCKED', at, reason: 'Claude is not signed in with a claude.ai subscription' };
  const r = report?.rate_limits;
  if (r?.extra_usage?.is_enabled === true)
    return { state: 'BLOCKED', at, reason: 'Claude usage credits are on. Turn them off to stay on the subscription' };
  if (!login || !Array.isArray(r?.limits) || r.extra_usage?.is_enabled !== false)
    return { state: 'BLOCKED', at, unread: true, reason: 'Claude subscription or quota not readable' };
  const windows = r.limits
    .filter((w: any) => Number.isFinite(w.percent))
    .map((w: any) => ({ kind: w.kind, percent: w.percent, reset: w.resets_at ? Date.parse(w.resets_at) : 0 }));
  return allowance(windows, false, login.subscriptionType);
}
// The sign-in with the user's own settings, and the built-in /usage command. No inference, and none
// of the user's hooks or servers is started for it.
export async function account() {
  let report: unknown, key: unknown;
  const [{ stdout }] = await Promise.all([
    promisify(execFile)(discover('claude').path, ['auth', 'status', '--json'], { env: userEnv(), cwd: homedir(), windowsHide: true, encoding: 'utf8', timeout: 20000 }),
    talk(
      {
        cwd: homedir(),
        args: ['--setting-sources', '', '--strict-mcp-config', '--tools', '', '--no-session-persistence'],
        first: user('/usage'),
        signal: AbortSignal.timeout(40000),
      },
      (e) => {
        if (e.type === 'system' && e.subtype === 'init') key = e.apiKeySource;
        if (e.usage_report) report = e.usage_report;
      },
    ),
  ]);
  return key === 'none' ? quota(JSON.parse(stdout), report) : quota(null, null);
}
function usageOf(u: any): Usage | null {
  if (!u || !Number.isFinite(u.input_tokens) || !Number.isFinite(u.output_tokens)) return null;
  const read = u.cache_read_input_tokens ?? 0,
    write = u.cache_creation_input_tokens ?? 0;
  return {
    input_tokens: u.input_tokens + read + write,
    cached_input_tokens: read,
    cache_write_input_tokens: write,
    output_tokens: u.output_tokens,
    ...(u.output_tokens_details?.thinking_tokens !== undefined ? { reasoning_output_tokens: u.output_tokens_details.thinking_tokens } : {}),
  };
}

// Claude keeps the sessions of a folder under a name made from its path. Only file names, the folder and
// the kind of start noted in the lines are read, never the conversation.
const projects = () => join(homedir(), '.claude', 'projects');
const store = (cwd: string) => join(projects(), cwd.replace(/[^a-z0-9]/gi, '-'));
const kept = (d: Delivery) => existsSync(join(store(d.cwd), d.session + '.jsonl'));
export function closed(cwd: string, limit = 5) {
  const dir = store(cwd);
  return (existsSync(dir) ? readdirSync(dir) : [])
    .filter((f) => f.endsWith('.jsonl') && isUuid(f.slice(0, -6)))
    .map((f) => ({ agent: 'claude' as const, session: f.slice(0, -6), cwd, updated: Math.round(statSync(join(dir, f)).mtimeMs) }))
    .sort((a, b) => b.updated - a.updated)
    .slice(0, limit);
}
// Pieces of the history file of a session, the first one and then from the end.
function* pieces(session: string) {
  for (const dir of existsSync(projects()) ? readdirSync(projects()) : []) {
    const file = join(projects(), dir, session + '.jsonl');
    if (!existsSync(file)) continue;
    const fd = openSync(file, 'r'),
      size = 1 << 18;
    try {
      const read = (at: number) => {
        const part = Buffer.alloc(size);
        return { dir, text: part.toString('utf8', 0, readSync(fd, part, 0, size, Math.max(0, at))) };
      };
      yield read(0);
      for (let at = fstatSync(fd).size - size; at > 0; at -= size) yield read(at);
    } finally {
      closeSync(fd);
    }
  }
}
// The folder can have been renamed since the first line, so the one that belongs to the place of the file counts.
export function folderOf(session: string) {
  let first: string | undefined;
  for (const { dir, text } of pieces(session))
    for (const [, raw] of text.matchAll(/"cwd":("(?:[^"\\]|\\.)*")/g)) {
      const cwd = JSON.parse(raw) as string;
      if (store(cwd).toLowerCase() === join(projects(), dir).toLowerCase() && existsSync(cwd)) return cwd;
      first ??= cwd;
    }
  return first;
}
// The Claude extension lists and opens no session that was started by a program, as `claude -p` does.
export function openable(session: string) {
  for (const { text } of pieces(session)) return !/^sdk-/.test(/"entrypoint":"([^"]*)"/.exec(text)?.[1] ?? '');
  return true;
}

const busy = 'the Claude session is busy with another turn. This follows by itself';
const pressed =
  'Stop was pressed in the Claude panel. After that Claude Code takes no message from Nexus until the user sends something there, any word will do. The waiting message then follows by itself';
// The surface is what the user chose, never what happens to be open. Without a choice an open tab is used,
// and a closed one is a question for the user. `away`: when the last turn without a window ended here.
export async function attach(home: string, session: Session | undefined, cwd: string, away = 0): Promise<Attached | Wait> {
  if (!session) return { session: { id: randomUUID(), cwd, background: true }, own: true, run: runOwn, close() {} };
  const open = agents().filter((a) => a.sessionId === session.id && a.kind === 'interactive');
  if (session.surface === 'background') {
    if (open.some((a) => a.status === 'busy' || a.status === 'waiting')) return { wait: 'a turn runs in the open window of this Claude session. This follows by itself', free: true };
    return { session, own: true, run: runOwn, close() {} };
  }
  if (!open.length) return { wait: 'this Claude session is not open in VS Code', closed: true };
  const row = windows(home, open).find((v) => v.session === session.id);
  if (!row) return { wait: 'another Claude process works in this session, or its VS Code window has no Nexus bridge yet and needs one reload', decide: open.every((a) => Date.now() - a.startedAt! > 60000) };
  if (row.status !== 'idle') return { wait: row.status === 'waiting' ? 'the Claude panel waits for the user. This follows by itself' : busy, free: true };
  if (open.some((a) => a.startedAt! < away)) return { wait: 'the VS Code tab of this Claude session does not know the last turn in the background', closed: true };
  if (row.stopped) return { wait: pressed, free: true, decide: true };
  return { session: { ...session, background: undefined }, own: false, run: (r) => runWindow(r), close() {} };
}
// Ends the idle process behind a VS Code tab that was started before `since`. The tab stays, and VS Code
// starts a new process with the whole history when the session is opened again. Until then the extension
// asks before anybody can go on in that tab. Only a process the bridge knows is one of VS Code.
export function endTab(home: string, session: string, since: number, except?: number) {
  const open = agents().filter((a) => a.sessionId === session && a.pid !== except);
  if (open.length !== 1 || open[0].status !== 'idle' || !(open[0].startedAt! < since)) return;
  if (windows(home, open)[0]?.status === 'idle') process.kill(open[0].pid);
}
// Without a window: Claude's own print mode with the user's settings, servers, skills and permission
// mode. What that mode would ask is asked.
async function runOwn(r: Request): Promise<Turn> {
  const d = r.delivery;
  const turn: Turn = { report: '', usage: null, effort: r.effort };
  let ended = false,
    heard = false,
    pid: number | undefined,
    count = 0;
  const failure = await talk(
    {
      cwd: d.cwd,
      args: [
        ...(kept(d) ? ['--resume', d.session] : ['--session-id', d.session]),
        ...(r.model ? ['--model', r.model] : []),
        ...(r.effort ? ['--effort', r.effort] : []),
        '--permission-prompt-tool',
        'stdio',
      ],
      first: user(r.text),
      signal: r.signal,
      spawned: (own) => r.spawned((pid = own)),
    },
    (e, send) => {
      if (e.type === 'assistant' && !heard && e.message.model !== '<synthetic>') {
        heard = true;
        r.heard();
        try {
          // From now on a tab that is still open would go on without this turn, or beside it.
          endTab(r.home, d.session, Infinity, pid);
        } catch {
          // The list of processes can fail. The tab is looked at again before the next turn in it.
        }
      }
      if (e.type === 'system' && e.subtype === 'init') {
        // Before the first request to the model.
        if (e.apiKeySource !== 'none') throw Error('Claude would use an API key. Nothing was sent');
        turn.model = e.model;
      } else if (e.type === 'rate_limit_event' && e.rate_limit_info?.isUsingOverage === true) throw Error('Claude started to use paid credits, stopped');
      else if (e.type === 'assistant' && e.message.content.some((b: any) => b.type === 'tool_use')) r.progress('working', ++count);
      else if (e.type === 'control_request') {
        const respond = (data: object) => send({ type: 'control_response', response: { request_id: e.request_id, ...data } });
        if (e.request?.subtype !== 'can_use_tool') return respond({ subtype: 'error', error: 'not supported by this client' });
        void permit(r, e.request).then(
          (response) => respond({ subtype: 'success', response }),
          () => {},
        );
      } else if (e.type === 'result') {
        ended = true;
        turn.usage = usageOf(e.usage);
        turn.denied = e.permission_denials?.map((v: any) => v.tool_name + ' ' + JSON.stringify(v.tool_input).slice(0, 200));
        turn.report = redact(e.result ?? '');
        if (e.is_error || e.subtype !== 'success') turn.failure = 'Claude: ' + (turn.report || e.subtype).slice(0, 400);
      }
    },
  );
  if (r.signal.aborted) throw Error('stopped');
  return { ...turn, failure: turn.failure || (ended ? undefined : failure || 'Claude ended without a result'), unsent: !heard };
}
// What was shortened says so. The whole request is in the detail.
const short = (s: string) => (s.length > 500 ? s.slice(0, 500) + ' ... (shortened, all of it in detail)' : s);
export async function permit(r: Request, q: any) {
  const input = q.input ?? {};
  if (q.tool_name === 'AskUserQuestion') {
    const list = input.questions ?? [];
    const { text = '' } = await r.ask({ question: true, what: list.map((v: any) => v.question).join('\n'), detail: list });
    return { behavior: 'allow', updatedInput: { ...input, answers: Object.fromEntries(list.map((v: any) => [v.question, text])) } };
  }
  const { allow, session, text } = await r.ask({
    what: q.tool_name + ' ' + short(String(input.command ?? input.file_path ?? input.url ?? q.description ?? '')),
    detail: { reason: q.decision_reason, input },
  });
  return allow
    ? { behavior: 'allow', updatedInput: input, ...(session && q.permission_suggestions ? { updatedPermissions: q.permission_suggestions } : {}) }
    : { behavior: 'deny', message: text || 'The user declined this' };
}
async function runWindow(r: Request) {
  const d = r.delivery,
    box = mailbox(r.home);
  box.prune();
  box.send({ ...d, text: '[Vmax ' + d.key + ']\n' + r.text, model: r.model, effort: r.effort });
  return watch(r);
}
async function watch(r: Request): Promise<Turn | Wait> {
  const d = r.delivery,
    box = mailbox(r.home);
  for (; ; await delay(950)) {
    if (r.signal.aborted) throw Error('stopped');
    const receipt = box.receipt(d);
    if (receipt?.state === 'started')
      r.progress(box.live().find((v) => v.session === d.session)?.status === 'waiting' ? 'waiting for the user in the Claude panel' : 'working', receipt.steps ?? 0);
    if (receipt?.state === 'done')
      return {
        report: redact(receipt.answer ?? ''),
        usage: usageOf(receipt.usage),
        model: receipt.model,
        effort: r.effort,
        failure: receipt.reason === 'answer' ? undefined : 'Claude turn ' + receipt.reason,
      };
    // Refused means the window stopped before any request to the model, so trying again is safe.
    if (receipt?.state === 'refused') return receipt.stopped ? { wait: pressed, free: true, decide: true } : { wait: 'Claude panel: ' + receipt.reason };
    if (!receipt) {
      // Another turn was quicker. Nothing was taken, so the message waits here and not in the window.
      const v = box.live().find((v) => v.session === d.session);
      if (v && v.at > d.created && v.status !== 'idle' && box.withdraw(d.key)) return { wait: busy, free: true };
    }
    if (receipt?.state !== 'started' && Date.now() >= d.expires) {
      // Claude Code holds the message until the turn before it has ended. It has it, so nothing is sent again.
      if (receipt && ['busy', 'waiting'].includes(box.live().find((v) => v.session === d.session)?.native)) {
        r.progress('Claude has the message and starts with it after the turn that runs now');
        continue;
      }
      box.cancel(d.key);
      if (!receipt) return { wait: 'the open Claude session did not take the message', free: true };
      throw Error('the Claude session claimed the message but did not start it');
    }
  }
}
export async function recover(r: Request): Promise<Turn | Wait | 'lost' | 'unsent'> {
  if (!r.delivery.own) return watch(r);
  return kept(r.delivery) ? 'lost' : 'unsent';
}
export async function settle(home: string, d: Delivery) {
  if (d.own) return { ended: true, unstarted: !d.heard, reason: 'stopped' };
  const box = mailbox(home);
  let receipt = box.receipt(d);
  const over = () => receipt && !['claimed', 'started'].includes(receipt.state);
  if (!over()) {
    if (box.cancel(d.key)) return { ended: true, unstarted: true, reason: 'stopped' };
    // The window looks every 1.8 s, so its confirmation is worth waiting for.
    for (const end = Date.now() + 4000; !over() && Date.now() < end; receipt = box.receipt(d)) await delay(150);
  }
  if (over()) return { ended: true, unstarted: receipt.state === 'refused', reason: 'stopped', usage: usageOf(receipt.usage) };
  const open = agents().some((a) => a.sessionId === d.session);
  return open && (receipt || Date.now() < d.expires + 3000)
    ? { ended: false, reason: 'Claude is still working. Stop requested, waiting for the panel to confirm it' }
    : { ended: true, unstarted: !receipt, reason: 'stopped' };
}
export const finish = (home: string, d: Delivery) => mailbox(home).finish(d.key);
