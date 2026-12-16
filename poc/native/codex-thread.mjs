// Zero-inference client for Codex threads owned by another process (for example the VS Code extension).
// Uses only app-server methods: thread/read, thread/list, thread/turns/list, thread/queue/*, thread/name/set.
// The owning app-server polls the shared queue every 10 s and starts the turn itself when the thread is idle.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { cleanEnv, discover } from '../../src/adapters.ts';

export async function server(cwd = process.cwd(), client = 'vmax-hub') {
  const bin = discover('codex');
  const args = ['app-server', ...['apps', 'plugins', 'remote_control', 'hooks'].flatMap((k) => ['--disable', k])];
  const child = spawn(bin.path, args, { env: cleanEnv(), cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  let id = 0;
  const pending = new Map(), events = [], listeners = new Set();
  const send = (m) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  createInterface({ input: child.stdout }).on('line', (line) => {
    const m = JSON.parse(line);
    if (m.method && m.id !== undefined) return send({ id: m.id, error: { code: -32601, message: 'not supported' } });
    if (m.method) { events.push(m); for (const f of listeners) f(m); return; }
    const p = pending.get(m.id); pending.delete(m.id);
    if (p) m.error ? p[1](Object.assign(Error(m.error.message), { code: m.error.code })) : p[0](m.result);
  });
  child.once('close', () => { for (const p of pending.values()) p[1](Error('app-server closed')); });
  const call = (method, params = {}) => new Promise((r, j) => { pending.set(++id, [r, j]); send({ id, method, params }); });
  await call('initialize', { clientInfo: { name: client, version: '0.3.0-poc' }, capabilities: { experimentalApi: true } });
  send({ method: 'initialized' });
  return { call, events, on: (f) => listeners.add(f), close: () => child.kill(), version: bin.version };
}
export const text = (t) => [{ type: 'text', text: t, text_elements: [] }];
// `key` becomes clientUserMessageId: persisted with the user message, so delivery can be checked after a crash.
export const queue = (s, threadId, message, key = randomUUID()) =>
  s.call('thread/queue/add', { threadId, input: text(message), clientUserMessageId: key }).then((r) => ({ key, id: r.queuedSubmission.id }));

// New thread that the extension lists (source=vscode once it has a turn). Settings are written before release,
// otherwise the panel applies the user's defaults on first open. Then close this server, queue from a new one and
// open openUrl(id): unsubscribe does not unload at once, so this server would take the item
// off the queue itself and, once closed, leave neither a queued item nor a turn (observed).
// A write sandbox makes Codex add the repository to [projects] as trusted in ~/.codex/config.toml.
export async function start(s, cwd, name, { model, effort, sandbox = 'read-only' }) {
  const { thread } = await s.call('thread/start', { cwd, model, sandbox, approvalPolicy: 'on-request', serviceTier: 'default', config: { model_reasoning_effort: effort } });
  return release(s, thread.id, name, { model, effort });
}
// Copy of a thread in another worktree. `lastTurnId` must be the last completed turn:
// a fork that inherits a stopped turn never drains its queue.
export async function fork(s, threadId, cwd, name, { model, effort, lastTurnId }) {
  const { thread } = await s.call('thread/fork', { threadId, cwd, lastTurnId });
  return release(s, thread.id, name, { model, effort });
}
async function release(s, threadId, name, { model, effort }) {
  await s.call('thread/name/set', { threadId, name });
  await s.call('thread/settings/update', { threadId, model, effort, serviceTier: 'default' });
  await s.call('thread/unsubscribe', { threadId });
  return threadId;
}
export const openUrl = (threadId) => 'vscode://openai.chatgpt/local/' + threadId;
// 'window' when another process holds the thread (its app-server drains the queue), 'free' when nobody does.
export async function owner(s, threadId) {
  try { await s.call('thread/resume', { threadId }); } catch (e) {
    if (/active writer/.test(e.message)) return 'window';
    throw e;
  }
  await s.call('thread/unsubscribe', { threadId });
  return 'free';
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const [, , cmd, threadId, arg] = process.argv;
  const s = await server();
  try {
    if (cmd === 'queue') console.log(JSON.stringify({ at: Date.now(), ...(await queue(s, threadId, arg)) }));
    if (cmd === 'pending') console.log(JSON.stringify((await s.call('thread/queue/list', { threadId })).data.map((q) => ({ id: q.id, key: q.clientUserMessageId }))));
    if (cmd === 'delete') console.log(JSON.stringify(await s.call('thread/queue/delete', { threadId, queuedSubmissionId: arg })));
    if (cmd === 'read') {
      const { thread: t } = await s.call('thread/read', { threadId, includeTurns: true });
      const { turns, ...meta } = t;
      console.log(JSON.stringify({ id: meta.id, name: meta.name, source: meta.source, originator: meta.originator, cwd: meta.cwd, status: meta.status, model: meta.model, effort: meta.reasoningEffort, git: meta.gitInfo,
        turns: turns.map((u) => ({ id: u.id, status: u.status, items: u.items.map((i) => ({ type: i.type, clientId: i.clientId, text: (i.text ?? i.command ?? i.content?.map?.((c) => c.text).join('') ?? '').slice(0, 160) })) })) }, null, 1));
    }
  } finally { s.close(); }
}
