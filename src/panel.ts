import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { gate, type Request, type Snapshot, type Turn } from './adapters.ts';
import { claudeUsage } from './claude.ts';
import { claudeRows, mailbox } from './bridge.ts';
import {
  codexAccess,
  codexCounters,
  codexRows,
  enqueue,
  panelOwner,
  readThread,
  recentTurns,
  same,
  server,
  type Rpc,
} from './codex-server.ts';
import type { Provider } from './contracts.ts';
import { globalPolicy, redact, type Step } from './policy.ts';
import type { Goal, Store } from './store.ts';
import { inspect, inspectCheckout, treePath } from './workspace.ts';

export type Delivery = {
  key: string;
  nonce: string;
  attempt: string;
  provider: Provider;
  session: string;
  created: number;
  expires: number;
};
export function binding(s: Store, project: string, provider: Provider) {
  return s.db.prepare('SELECT * FROM bindings WHERE project=? AND provider=?').get(project, provider);
}
export function selection(s: Store, g: Goal, step: Step, cwd: string) {
  const { brief: b, p } = g;
  if (p.delivery) return p.delivery.session;
  if (step.role === 'review' || b.surface === 'headless' || p.sessions[p.index] || p.fork) return;
  if (!s.project(g.project).policy.panel || globalPolicy(s.home).panel === false || b.policy.panel === false)
    return;
  const saved = binding(s, g.project, step.runtime);
  const fixed =
    p.panels?.[p.index] ?? (step.runtime === p.rights.plan[0].runtime ? b.panelSession : undefined);
  if (fixed) return fixed;
  if (saved && same(String(saved.cwd), cwd) && (b.session !== 'new' || Number(saved.confirmed) >= g.created))
    return String(saved.session);
  if (p.opening?.[p.index]) return '';
  if (saved && b.surface === 'panel' && b.session !== 'new') return '';
  if (b.session === 'new') return b.surface === 'panel' ? null : undefined;
  if (step.runtime === 'codex' && b.surface !== 'panel' && process.platform === 'win32') {
    const tasks = execFileSync(
      join(process.env.SystemRoot!, 'System32', 'tasklist.exe'),
      ['/FI', 'IMAGENAME eq Code.exe', '/NH'],
      { encoding: 'utf8', windowsHide: true, timeout: 4000 },
    );
    if (!/Code\.exe/i.test(tasks)) return;
  }
  const available = step.runtime === 'codex' ? codexRows(cwd) : claudeRows(s.home, cwd);
  if (available.length) return '';
  if (b.surface === 'panel') return null;
}
export function compatible(row: ReturnType<typeof codexRows>[number], step: Step) {
  const access = codexAccess(row.policy, row.cwd);
  if (
    row.approval !== 'on-request' ||
    access === 'unknown' ||
    (step.role !== 'implement' && access !== 'read')
  )
    return 'incompatible Codex permissions, use restricted on-request mode';
  if (row.model !== step.model || (row.effort ?? 'medium') !== step.effort)
    return 'Codex model or effort mismatch';
}
export function panelReport(text: string) {
  const match = /(?:^|\n)VMAX:\s*(done|blocked|needs_user|reject)\s*$/i.exec(text.trimEnd());
  const report = (match ? text.slice(0, match.index) : text).trim();
  return JSON.stringify({
    status: report && match ? match[1].toLowerCase() : 'needs_user',
    report: report || 'Empty response. Inspect the panel.',
  });
}
const wait = (reason: string) => ({ state: 'WAITING_SESSION' as const, reason });
const findTurn = (t: any, key: string) =>
  t.turns.find((v: any) => v.items.some((i: any) => i.type === 'userMessage' && i.clientId === key));
async function queued(s: Rpc, d: Delivery) {
  return (await s.call('thread/queue/list', { threadId: d.session })).data.find(
    (q: any) => q.clientUserMessageId === d.key,
  );
}
export async function cancelDelivery(home: string, cwd: string, d: Delivery) {
  if (d.provider === 'claude') {
    mailbox(home).cancel(d.key);
    return 'abort requested. Check for running shell processes before reuse';
  }
  const rpc = await server(home);
  try {
    const threadId = d.session,
      q = await queued(rpc, d);
    if (q) await rpc.call('thread/queue/delete', { threadId, queuedSubmissionId: q.id });
    const v = findTurn(await readThread(rpc, threadId, cwd), d.key);
    if (v && v.completedAt == null) {
      await rpc.call('turn/interrupt', { threadId, turnId: v.id });
      return 'interrupt requested, confirm Stop in panel';
    }
    return v
      ? 'turn already ended'
      : q
        ? 'removed from queue, verify panel'
        : 'delivery uncertain, check panel';
  } finally {
    rpc.close();
  }
}
// An abort ends the model turn, not necessarily a shell it started. Require an
// operator check as well as a stable checkout before releasing this lease.
export async function reconcile(s: Store, g: Goal) {
  const d = g.p.delivery;
  if (!d || g.owner || (!g.p.uncertain && g.state !== 'CANCELLED'))
    throw Error('no idle unresolved delivery');
  const cwd = g.p.checkout ? g.repo : treePath(s.home, g.p.key);
  const candidate = () =>
    g.p.checkout
      ? inspectCheckout(cwd, g.base, g.p.rights, g.p.checkout)
      : inspect(cwd, g.repo, g.p.key, g.base, g.p.rights);
  const before = candidate().id;
  let usage = null;
  if (d.provider === 'claude') {
    const receipt = mailbox(s.home).receipt(d, cwd);
    if (receipt?.state === 'started' || receipt?.state === 'claimed' || (!receipt && Date.now() < d.expires))
      throw Error('native delivery still pending. Check Stop, shell processes and mailbox');
    if (receipt?.state === 'done') usage = claudeUsage(receipt.usage);
  } else {
    const rpc = await server(s.home);
    try {
      if (await queued(rpc, d)) throw Error('native prompt still queued');
      const t = await readThread(rpc, d.session, cwd),
        v = findTurn(t, d.key);
      if ((v && v.completedAt == null) || (!v && Date.now() < d.expires + 15000))
        throw Error('check Stop in panel or wait for expiry');
      if (v) usage = codexCounters(t, v.id).usage;
    } finally {
      rpc.close();
    }
  }
  await delay(3000);
  if (before !== candidate().id) throw Error('workspace still changing');
  return { usage, key: d.key, stable: before };
}
async function observe(s: Store, g: Goal, r: Request, d: Delivery, rpc?: Rpc): Promise<Turn> {
  const session = d.session;
  let missing = 0,
    last = '';
  const progress = (stage: string, count = 0) => {
    if (last === stage + count) return;
    last = stage + count;
    s.record(g, 'progress', { attempt: d.attempt, stage, count });
  };
  for (;;) {
    if (r.signal.aborted || Date.now() >= r.deadline) throw Error('cancelled or expired');
    if (rpc) {
      const t = await recentTurns(rpc, session, r.tree),
        turn = findTurn(t, d.key);
      if (turn) {
        if (t.turns.at(-1) !== turn || turn.items.filter((i: any) => i.type === 'userMessage').length !== 1)
          throw Error('intervening user turn. Inspect the panel');
        progress('started', turn.items.length);
        if (turn.completedAt != null) {
          const items: Record<string, number> = Object.create(null);
          let report = '';
          for (const i of turn.items) {
            items[i.type] = (items[i.type] ?? 0) + 1;
            if (i.type === 'agentMessage') report = redact(i.text);
          }
          return {
            session,
            items,
            report,
            ...codexCounters(t, turn.id),
            failure: turn.status !== 'completed' ? 'native turn ' + turn.status : undefined,
          };
        }
      } else if (await queued(rpc, d)) {
        if (Date.now() >= d.expires) throw Error('queue expired');
        missing = 0;
        progress('queued');
      } else {
        missing ||= Date.now();
        if (Date.now() - missing > 15000) throw Error('no queue item or matching turn');
      }
    } else {
      const receipt = mailbox(s.home).receipt(d, r.tree);
      if (receipt) progress(receipt.state, receipt.steps ?? 0);
      if (receipt?.state === 'done') {
        const u = claudeUsage(receipt.usage);
        return {
          session,
          items: { turn: 1, ...(Number.isSafeInteger(receipt.steps) ? { steps: receipt.steps } : {}) },
          report: redact(receipt.answer),
          usage: u,
          total: null,
          failure:
            receipt.reason !== 'answer' || receipt.model !== r.step.model
              ? 'Claude ' + receipt.reason + ' or model changed. Check shell processes'
              : undefined,
        };
      }
      if (receipt && !['claimed', 'started'].includes(receipt.state))
        throw Error('Claude ' + receipt.state + ' ' + receipt.reason);
      if (receipt?.state !== 'started' && Date.now() >= d.expires) throw Error('mailbox delivery expired');
    }
    await delay(950);
  }
}
export async function panel(
  s: Store,
  g: Goal,
  r: Request,
  session: string,
  attempt: string,
  audit: (q: Snapshot, after?: boolean) => void,
  dispatch: (d: Delivery) => void,
  record: (turn: Turn) => void,
) {
  const provider = r.step.runtime;
  let committing = false;
  let rpc: Rpc | undefined,
    d = g.p.delivery;
  try {
    if (provider === 'codex') rpc = await server(s.home);
    if (!d) {
      if (
        provider === 'claude' &&
        !claudeRows(s.home, r.tree).some((v) => v.session === session && v.status === 'idle')
      )
        return wait('open the bound Claude session with bridge enabled and wait until idle');
      if (rpc) {
        const row = codexRows(r.tree).find((v) => v.session === session);
        if (!row) return wait('unknown or wrong Codex workspace');
        const issue = compatible(row, r.step);
        if (issue) return wait(issue);
      }
      const { snapshot } = await gate(r.step, r.tree, r.dir, r.cap, r.signal, r.web);
      audit(snapshot);
      if (snapshot.state !== 'READY') return snapshot;
      if (rpc) {
        const t = await readThread(rpc, session, r.tree);
        if (t.turns.length && t.turns.at(-1).completedAt == null)
          return wait('Codex busy or incomplete turn');
        if ((await panelOwner(rpc, session)) !== 'open')
          return wait('open the bound Codex session in VS Code');
        const row = codexRows(r.tree).find((v) => v.session === session);
        if (!row) return wait('workspace or Codex session metadata missing');
        const issue = compatible(row, r.step);
        if (issue) return wait(issue);
      } else {
        const rows = claudeRows(s.home, r.tree).filter((row) => row.session === session);
        if (rows.length !== 1) return wait('open the bound Claude session with bridge enabled');
        const row = rows[0];
        if (row.status !== 'idle') return wait('Claude session busy');
        if (
          row.model !== r.step.model ||
          (row.approval && !['default', 'acceptEdits', 'plan'].includes(row.approval))
        )
          return wait('Claude model or permission mismatch');
        mailbox(s.home).prune();
      }
      const created = Date.now();
      const delivery = {
        attempt,
        provider,
        session,
        created,
        expires: Math.min(created + 45000, r.deadline),
        key: randomUUID(),
        nonce: randomUUID(),
      };
      const text = '[VMax ' + delivery.key + ']\n' + r.prompt;
      r.signal.throwIfAborted();
      committing = true;
      dispatch(delivery);
      d = delivery;
      if (Date.now() >= d.expires) throw Error('delivery expired before enqueue');
      if (rpc) await enqueue(rpc, session, text, d.key);
      else
        mailbox(s.home).send({
          ...d,
          text,
          cwd: r.tree,
          cap: r.cap,
          fiveHour: snapshot.fiveHour,
          weekly: snapshot.weekly,
          model: r.step.model,
          effort: r.step.effort,
          write: g.p.rights.write,
          protected: g.p.rights.protected,
          readOnly: r.step.role !== 'implement',
          web: r.web,
        });
    }
    const result = await observe(s, g, r, d, rpc);
    record(result);
    if (!r.signal.aborted) audit((await gate(r.step, r.tree, r.dir, r.cap, r.signal, r.web)).snapshot, true);
    return result;
  } catch (e) {
    if (committing && !d) throw e;
    if (!d) return wait('panel capability unavailable. Verify version, workspace and ownership');
    if (e instanceof Error && e.message.includes('intervening user turn')) throw e;
    const status = await cancelDelivery(s.home, r.tree, d).catch(
      () => 'use Stop in the panel and check native activity',
    );
    throw Error((e instanceof Error ? e.message : 'unknown delivery') + '. ' + status);
  } finally {
    rpc?.close();
  }
}
