// Minimal JSON-RPC client for `codex app-server` over stdio. No dependencies.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { discover, subscriptionEnv } from './discover.mjs';

export function startCodex({ onServerRequest } = {}) {
  const bin = discover('codex');
  if (!bin.path) throw new Error('codex executable not found');
  const { env, removed } = subscriptionEnv();
  const child = spawn(bin.path, ['app-server'], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  child.stderr.on('data', () => {});
  let nextId = 1;
  const pending = new Map();
  const listeners = new Set();
  const send = (o) => child.stdin.write(JSON.stringify(o) + '\n');
  createInterface({ input: child.stdout }).on('line', async (line) => {
    let m; try { m = JSON.parse(line); } catch { return; }
    if (m.id !== undefined && !m.method && pending.has(m.id)) {
      const { res, rej } = pending.get(m.id); pending.delete(m.id);
      return m.error ? rej(Object.assign(new Error(m.error.message), { rpc: m.error })) : res(m.result);
    }
    if (m.id !== undefined && m.method && onServerRequest) {
      // Server -> client request (approvals, user input). Unknown requests are declined by default (fail closed).
      const result = await onServerRequest(m).catch(() => ({ decision: 'decline' }));
      send({ jsonrpc: '2.0', id: m.id, result });
    }
    for (const l of [...listeners]) l(m);
  });
  const call = (method, params) => new Promise((res, rej) => {
    const id = nextId++; pending.set(id, { res, rej }); send({ jsonrpc: '2.0', id, method, params });
  });
  const waitFor = (pred, ms = 120000) => new Promise((res, rej) => {
    const f = (m) => { if (pred(m)) { clearTimeout(t); listeners.delete(f); res(m); } };
    const t = setTimeout(() => { listeners.delete(f); rej(new Error('timeout')); }, ms);
    listeners.add(f);
  });
  const init = async () => {
    await call('initialize', { clientInfo: { name: 'vmax-hub-poc', title: 'VMax Hub PoC', version: '0.0.1' } });
    send({ jsonrpc: '2.0', method: 'initialized' });
  };
  return { child, bin, removed, call, waitFor, init, on: (f) => listeners.add(f), close: () => child.kill() };
}

export const text = (t) => [{ type: 'text', text: t, text_elements: [] }];
