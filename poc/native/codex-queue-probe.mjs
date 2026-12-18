// Codex 0.179 queue probe. A owns a test thread, B adds to its queue. CODEX_BIN=PATH node poc/native/codex-queue-probe.mjs THREAD CWD WAIT_S [start-b|start-a]
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
const [thread, cwd, waitS = '30', mode] = process.argv.slice(2);
const bin = process.env.CODEX_BIN ?? 'codex';
const t0 = Date.now(), ts = () => ((Date.now() - t0) / 1000).toFixed(1) + 's';
function rpc(name) {
  const c = spawn(bin, ['app-server', '-c', 'forced_login_method="chatgpt"', '-c', 'windows.sandbox="elevated"', '--disable', 'apps', '--disable', 'plugins', '--disable', 'remote_control', '--disable', 'hooks'], { cwd, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  let n = 0; const pend = new Map();
  createInterface({ input: c.stdout }).on('line', (l) => {
    const m = JSON.parse(l);
    if (m.method && m.id !== undefined) { console.log(ts(), name, 'server request', m.method); c.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'no' } }) + '\n'); return; }
    if (m.method) { if (/queue|turn\/|thread\/status/.test(m.method)) console.log(ts(), name, 'note', m.method, JSON.stringify(m.params).slice(0, 140)); return; }
    pend.get(m.id)?.(m); pend.delete(m.id);
  });
  const call = (method, params) => new Promise((ok) => { const id = ++n; pend.set(id, (m) => ok(m.error ? { error: m.error } : m.result)); c.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  return { c, call, init: async () => { await call('initialize', { clientInfo: { name: 'vmax-exp', version: '0' }, capabilities: { experimentalApi: true } }); c.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'initialized' }) + '\n'); } };
}
const A = rpc('A'), B = rpc('B');
await A.init(); await B.init();
const show = (x) => JSON.stringify(x).slice(0, 260);
console.log(ts(), 'A resume', show(await A.call('thread/resume', { threadId: thread, excludeTurns: true })).slice(0, 80));
console.log(ts(), 'B resume', show(await B.call('thread/resume', { threadId: thread, excludeTurns: true })));
const add = await B.call('thread/queue/add', { threadId: thread, input: [{ type: 'text', text: 'Reply with exactly: ok. Do not use tools.', text_elements: [] }], clientUserMessageId: randomUUID() });
const id = add.queuedSubmission?.id; console.log(ts(), 'B add', id);
if (mode) { const who = mode === 'start-a' ? A : B; console.log(ts(), mode, show(await who.call('thread/queue/start', { threadId: thread, queuedSubmissionId: id }))); }
await new Promise((r) => setTimeout(r, +waitS * 1000));
console.log(ts(), 'A list', show((await A.call('thread/queue/list', { threadId: thread })).data?.map((d) => d.id)));
if (id) console.log(ts(), 'cleanup', show(await B.call('thread/queue/delete', { threadId: thread, queuedSubmissionId: id })));
A.c.kill(); B.c.kill(); process.exit(0);
