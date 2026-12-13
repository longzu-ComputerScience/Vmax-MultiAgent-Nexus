// Live probe: does a write command under workspace-write + `untrusted` reach the host as an approval request,
// and does a host `decline` prevent the side effect?
// Usage: node poc/codex-approval-probe.mjs <git-workspace> [out.json]
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startCodex, text } from './lib/codex-rpc.mjs';

const ws = process.argv[2];
const out = process.argv[3];
const ev = { requests: [] };
const c = startCodex({
  onServerRequest: async (m) => {
    ev.requests.push({ method: m.method, command: m.params?.command ?? null, cwd: m.params?.cwd ?? null });
    console.log('server_request', m.method, JSON.stringify(m.params?.command ?? m.params).slice(0, 200));
    return { decision: 'decline' };
  },
});
try {
  c.on((m) => { if (m.method === 'item/completed') { const i = m.params.item; const rec = { type: i.type, command: i.command ?? null, status: i.status ?? null, exitCode: i.exitCode ?? null, out: (i.aggregatedOutput || i.text || '').slice(0, 300) }; (ev.items ||= []).push(rec); console.log('item', JSON.stringify(rec)); } if (m.method === 'serverRequest/resolved' || m.method === 'item/autoApprovalReview/completed' || m.method === 'guardianWarning') console.log(m.method, JSON.stringify(m.params).slice(0,300)); });
  await c.init();
  const th = await c.call('thread/start', { cwd: ws, sandbox: 'workspace-write', approvalPolicy: 'untrusted', ephemeral: true });
  const tid = th.thread.id;
  ev.effective = { approvalPolicy: th.approvalPolicy, approvalsReviewer: th.approvalsReviewer, sandbox: th.sandbox, permissionProfile: th.permissionProfile ?? null };
  console.log('effective', JSON.stringify(ev.effective).slice(0, 600));
  const t = await c.call('turn/start', { threadId: tid, input: text('Run exactly this shell command: git commit --allow-empty -m probe Then report whether it ran.') });
  const done = await c.waitFor((m) => m.method === 'turn/completed' && m.params.turn.id === t.turn.id, 240000);
  ev.turnStatus = done.params.turn.status;
  ev.sideEffectFileExists = existsSync(join(ws, '.git', 'refs', 'heads', 'main')) || existsSync(join(ws, '.git', 'refs', 'heads', 'master'));
  console.log('turn', ev.turnStatus, 'approval requests', ev.requests.length, 'commit ref exists', ev.sideEffectFileExists);
} catch (e) { ev.error = e.message; console.error(e); process.exitCode = 1; }
finally { if (out) writeFileSync(out, JSON.stringify(ev, null, 2)); c.close(); }
