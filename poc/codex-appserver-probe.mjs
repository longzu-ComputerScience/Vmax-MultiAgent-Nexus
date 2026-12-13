// Live probe of `codex app-server` (stdio JSON-RPC) on ChatGPT subscription auth.
// Checks: auth type gate, quota read, approval request routed to host (declined), steer, interrupt, resume.
// Usage: node poc/codex-appserver-probe.mjs <workspace-dir> [evidence-out.json]
// Prints no email or account identifiers.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { discover, subscriptionEnv } from './lib/discover.mjs';

const ws = process.argv[2];
const outFile = process.argv[3];
if (!ws) { console.error('usage: codex-appserver-probe.mjs <workspace> [out.json]'); process.exit(2); }

const bin = discover('codex');
const { env, removed } = subscriptionEnv();
const child = spawn(bin.path, ['app-server'], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
const evidence = { binary: bin.v.raw, source: bin.source, removedEnv: removed, steps: [] };
const log = (step, data) => { evidence.steps.push({ t: Date.now(), step, ...data }); console.log(step, JSON.stringify(data).slice(0, 300)); };

let nextId = 1;
const pending = new Map();
const listeners = [];
child.stderr.on('data', () => {});
createInterface({ input: child.stdout }).on('line', (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id !== undefined && (m.result !== undefined || m.error !== undefined) && pending.has(m.id)) {
    const { res, rej } = pending.get(m.id); pending.delete(m.id);
    m.error ? rej(Object.assign(new Error(m.error.message), { rpc: m.error })) : res(m.result);
    return;
  }
  for (const l of [...listeners]) l(m);
});
const send = (o) => child.stdin.write(JSON.stringify(o) + '\n');
const call = (method, params) => new Promise((res, rej) => { const id = nextId++; pending.set(id, { res, rej }); send({ jsonrpc: '2.0', id, method, params }); });
const waitFor = (pred, ms = 120000) => new Promise((res, rej) => {
  const t = setTimeout(() => { listeners.splice(listeners.indexOf(f), 1); rej(new Error('timeout')); }, ms);
  const f = (m) => { if (pred(m)) { clearTimeout(t); listeners.splice(listeners.indexOf(f), 1); res(m); } };
  listeners.push(f);
});
const text = (t) => [{ type: 'text', text: t, text_elements: [] }];

// Host policy for approvals in this probe: decline everything and record it.
listeners.push((m) => {
  if (m.id !== undefined && m.method && /requestApproval|Approval$/.test(m.method)) {
    log('approval_request', { method: m.method, command: m.params?.command ?? null, reason: m.params?.reason ?? null });
    send({ jsonrpc: '2.0', id: m.id, result: { decision: 'decline' } });
  }
});

try {
  await call('initialize', { clientInfo: { name: 'vmax-hub-poc', title: 'VMax Hub PoC', version: '0.0.1' } });
  send({ jsonrpc: '2.0', method: 'initialized' });

  const acct = await call('account/read', {});
  const authType = acct.account?.type ?? null;
  log('account', { type: authType, planType: acct.account?.planType ?? null, requiresOpenaiAuth: acct.requiresOpenaiAuth });
  if (authType !== 'chatgpt') throw new Error(`auth gate failed: account type ${authType}, refusing to run`);

  const rl = await call('account/rateLimits/read', {});
  const r = rl.rateLimits || {};
  log('rate_limits', {
    ordinaryUsageAllowed: rl.ordinaryUsageAllowed ?? null,
    primary: r.primary, secondary: r.secondary, credits: r.credits, planType: r.planType,
    rateLimitReachedType: r.rateLimitReachedType ?? null, spendControlReached: r.spendControlReached ?? null,
  });

  const th = await call('thread/start', { cwd: ws, sandbox: 'read-only', approvalPolicy: 'untrusted', ephemeral: false });
  const threadId = th.thread.id;
  log('thread_started', { threadId });

  // 1) Approval: ask for a command that needs approval under `untrusted`.
  let t1 = await call('turn/start', { threadId, input: text('Create a file named probe.txt containing "x" using a shell command. If it is not allowed, reply BLOCKED.') });
  let done = await waitFor((m) => m.method === 'turn/completed' && m.params.turn.id === t1.turn.id);
  log('turn1_completed', { status: done.params.turn.status, error: done.params.turn.error ?? null });

  // 2) Steer: start a long-ish turn, steer it mid-flight.
  const t2 = await call('turn/start', { threadId, input: text('Without using any tools, write the numbers 1 to 300, one per line.') });
  await waitFor((m) => m.method === 'item/agentMessage/delta' && m.params.turnId === t2.turn.id, 60000);
  try {
    await call('turn/steer', { threadId, expectedTurnId: t2.turn.id, input: text('Change of plan: stop the list now and reply only with the word STEERED.') });
    log('steer_sent', { ok: true });
  } catch (e) { log('steer_sent', { ok: false, error: e.rpc ?? e.message }); }
  done = await waitFor((m) => m.method === 'turn/completed' && m.params.turn.id === t2.turn.id);
  log('turn2_completed', { status: done.params.turn.status });

  // 3) Interrupt.
  const t3 = await call('turn/start', { threadId, input: text('Without using any tools, write the numbers 1 to 500, one per line.') });
  await waitFor((m) => m.method === 'item/agentMessage/delta' && m.params.turnId === t3.turn.id, 60000);
  await call('turn/interrupt', { threadId, turnId: t3.turn.id });
  done = await waitFor((m) => m.method === 'turn/completed' && m.params.turn.id === t3.turn.id);
  log('turn3_completed', { status: done.params.turn.status });

  const items = await call('thread/read', { threadId, includeTurns: true }).catch((e) => ({ error: e.message }));
  const lastMsgs = (items.thread?.turns || []).map((t) => ({ id: t.id, status: t.status, last: (t.items || []).filter((i) => i.type === 'agentMessage').map((i) => (i.text || '').slice(-60)).slice(-1)[0] }));
  log('thread_read', { turns: lastMsgs });
  evidence.threadId = threadId;
} catch (e) {
  log('error', { message: e.message, rpc: e.rpc ?? null });
  process.exitCode = 1;
} finally {
  if (outFile) writeFileSync(outFile, JSON.stringify(evidence, null, 2));
  child.kill();
}
