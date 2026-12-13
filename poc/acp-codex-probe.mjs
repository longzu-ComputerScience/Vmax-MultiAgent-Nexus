// Live smoke test of codex-acp (ACP v1 over stdio), pointed at the discovered Codex binary via CODEX_PATH.
// Records: auth methods, agent capabilities, session/new, one prompt, which update kinds arrive (usage? quota?), cancel.
// Usage: node poc/acp-codex-probe.mjs <path-to-codex-acp/dist/index.js> <workspace> [out.json]
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { discover, subscriptionEnv } from './lib/discover.mjs';

const [entry, ws, outFile] = process.argv.slice(2);
const codex = discover('codex');
const { env } = subscriptionEnv({ CODEX_PATH: codex.path, NO_BROWSER: '1' });
const child = spawn(process.execPath, [entry], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
let stderr = ''; child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
let id = 1; const pending = new Map(); const updates = {}; const ev = { codexPath: codex.v.raw };
createInterface({ input: child.stdout }).on('line', (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id !== undefined && !m.method && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); return m.error ? p.rej(Object.assign(new Error(m.error.message), { rpc: m.error })) : p.res(m.result); }
  if (m.method === 'session/update') { const k = m.params?.update?.sessionUpdate; updates[k] = (updates[k] || 0) + 1; if (/usage|quota|limit/i.test(k)) (ev.usageSamples ||= []).push(m.params.update); }
  else if (m.method && m.id !== undefined) { (ev.serverRequests ||= []).push(m.method); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { outcome: { outcome: 'cancelled' } } }) + '\n'); }
  else if (m.method) (ev.otherNotifications ||= []).push(m.method);
});
const call = (method, params) => new Promise((res, rej) => { const i = id++; pending.set(i, { res, rej }); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i, method, params }) + '\n'); });
const t0 = Date.now();
try {
  const init = await call('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'vmax-hub-poc', version: '0.0.1' } });
  ev.initMs = Date.now() - t0;
  ev.authMethods = (init.authMethods || []).map((a) => a.id);
  ev.agentCapabilities = init.agentCapabilities; ev.agentInfo = init.agentInfo;
  const s = await call('session/new', { cwd: ws, mcpServers: [] });
  ev.sessionId = s.sessionId; ev.modes = s.modes?.availableModes?.map((m) => m.id); ev.configOptions = (s.configOptions || []).map((o) => o.id);
  const r = await call('session/prompt', { sessionId: s.sessionId, prompt: [{ type: 'text', text: 'Reply with exactly the word PONG. Do not use tools.' }] });
  ev.stopReason = r.stopReason; ev.promptUsage = r.usage ?? null;
  ev.updates = updates;
} catch (e) { ev.error = e.message; ev.rpc = e.rpc ?? null; ev.stderrTail = stderr.slice(-600); process.exitCode = 1; }
finally { ev.totalMs = Date.now() - t0; console.log(JSON.stringify(ev, null, 1).slice(0, 3500)); if (outFile) writeFileSync(outFile, JSON.stringify(ev, null, 2)); child.kill(); }
