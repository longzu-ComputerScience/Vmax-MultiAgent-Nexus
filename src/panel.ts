import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { gate, type Request, type Snapshot, type Turn, type Usage } from './adapters.ts';
import { claudeUsage } from './claude.ts';
import { agents, claudeRows, mailbox } from './bridge.ts';
import {
  codexCounters,
  codexRows,
  enqueue,
  panelOwner,
  readThread,
  nativeSettings,
  readOnlySession,
  recentTurns,
  restoreSettings,
  runCodex,
  server,
  type Rpc,
} from './codex-server.ts';
import { models, type Provider } from './contracts.ts';
import { globalPolicy, redact, same, type Step } from './policy.ts';
import { sessionDirs, sessionScope } from './places.ts';
import { active, type Goal, type Store } from './store.ts';
import { treePath } from './workspace.ts';

export type Delivery = {
  key: string;
  nonce: string;
  attempt: string;
  provider: Provider;
  session: string;
  // The folder the session is open in. Absent before 0.7: the repository or worktree.
  cwd?: string;
  created: number;
  expires: number;
  // Codex: the Hub ran the turn itself in the session while no window held it.
  owner?: boolean;
  native?: Record<string, unknown>;
};
export function binding(s: Store, project: string, provider: Provider) {
  return s.db.prepare('SELECT * FROM bindings WHERE project=? AND provider=?').get(project, provider);
}
// One session belongs to one project, also when several projects share a workspace.
export function boundElsewhere(s: Store, session: string, project = '') {
  const row = s.db.prepare('SELECT project FROM bindings WHERE session=? AND project<>?').get(session, project);
  return row && String(row.project);
}
// Where the chosen session is open. Undefined when it is not open or belongs to another folder.
export function sessionCwd(s: Store, g: Goal, provider: Provider, session: string, tree: string) {
  if (g.p.delivery) return g.p.delivery.cwd ?? tree;
  const dirs = sessionDirs(s.project(g.project), tree);
  if (dirs.length === 1) return tree;
  const saved = binding(s, g.project, provider);
  if (saved?.session === session) return dirs.find((dir) => same(String(saved.cwd), dir));
  const rows = provider === 'codex' ? dirs.flatMap(codexRows) : claudeRows(s.home, dirs);
  return rows.find((v) => v.session === session)?.cwd;
}
const hubMade = (s: Store, id: string) => !!s.db.prepare('SELECT 1 FROM native_sessions WHERE id=?').get(id);
export function selection(s: Store, g: Goal, step: Step, tree: string) {
  const { brief: b, p } = g;
  if (p.delivery) return p.delivery.session;
  if (step.role === 'review' || b.surface === 'headless' || p.sessions[p.index] || p.fork) return;
  if (!s.project(g.project).policy.panel || globalPolicy(s.home).panel === false || b.policy.panel === false)
    return;
  const saved = binding(s, g.project, step.runtime);
  const fixed =
    p.panels?.[p.index] ?? (step.runtime === p.rights.plan[0].runtime ? b.panelSession : undefined);
  if (fixed) return fixed;
  const dirs = sessionDirs(s.project(g.project), tree);
  if (saved && dirs.some((dir) => same(String(saved.cwd), dir)) && (b.session !== 'new' || Number(saved.confirmed) >= g.created))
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
  const available = step.runtime === 'codex' ? dirs.flatMap(codexRows) : claudeRows(s.home, dirs);
  if (available.length) return '';
  if (b.surface === 'panel') return null;
}
// The session's permission mode, sandbox and tools are the user's choice and stay as they are.
export function compatible(row: ReturnType<typeof codexRows>[number], step: Step) {
  // Same rule as the Claude panel: a model outside the subscription list is never sent to.
  if (!models.codex.includes(String(row.model)))
    return 'Codex session uses ' + row.model + ', the Hub sends only to ' + models.codex.join(', ');
  if (
    !step.keep?.model && row.model !== step.model ||
    (!step.keep?.effort && (row.effort ?? 'medium') !== step.effort)
  )
    return 'brief asks for ' + step.model + ' ' + step.effort + ', the open Codex session uses ' + row.model + ' ' + row.effort;
}
// The user's choice in the open session stands unless the brief names a model or effort.
// Switching either mid-conversation also discards the prompt cache.
export function adopt(step: Step, row: { model: unknown; effort?: unknown }): Step {
  const effort = ['low', 'medium', 'high', 'xhigh'].find((e) => e === row.effort) as Step['effort'] | undefined;
  return {
    ...step,
    model: step.keep?.model && typeof row.model === 'string' ? row.model : step.model,
    effort: (step.keep?.effort && effort) || step.effort,
  };
}
// From 0.180 the process that holds a Codex session runs messages other clients queue for it.
// Measured on 0.179: they stayed in the queue for ever.
export const queueRuns = (version = '') => {
  const [, major, minor] = /(\d+)\.(\d+)\./.exec(version) ?? [];
  return Number(major) > 0 || Number(minor) >= 180;
};
export type Wait = { state: 'WAITING_SESSION'; reason: string; undelivered?: boolean };
// Owner mode reads its turn back from the thread, so runCodex's own usage is not used.
const none: Usage = { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 };
const wait = (reason: string, undelivered = false): Wait => ({ state: 'WAITING_SESSION', reason, undelivered });
// Codex marks a turn whose process ended as interrupted but leaves completedAt empty.
const finished = (turn: any) => turn.completedAt != null || (typeof turn.status === 'string' && turn.status !== 'inProgress');
// Read from outside, a turn still running in a VS Code window also looks interrupted without
// completedAt (seen live on 0.180). It is over only when no window holds the session any more.
export async function turnOver(turn: any, windowed: boolean, holder: () => Promise<string>) {
  if (turn.completedAt != null) return true;
  if (!finished(turn)) return false;
  return !windowed || (await holder()) === 'closed';
}
const findTurn = (t: any, key: string) =>
  t.turns.find((v: any) => v.items.some((i: any) => i.type === 'userMessage' && i.clientId === key));
async function queued(s: Rpc, d: Delivery) {
  return (await s.call('thread/queue/list', { threadId: d.session })).data.find(
    (q: any) => q.clientUserMessageId === d.key,
  );
}
// Shells a Claude turn started can outlive its abort. Only direct shell children of that
// session's process, created after this delivery, belong to the Hub's turn.
export function leftoverShells(session: string, since: number) {
  const pid = agents().find((a) => a.sessionId === session)?.pid;
  if (!pid || process.platform !== 'win32') return [];
  const out = execFileSync(
    join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'Get-CimInstance Win32_Process -Filter "ParentProcessId=' +
        pid +
        '" | ForEach-Object { $_.ProcessId.ToString() + " " + $_.Name + " " + ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() }',
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 12000, stdio: ['ignore', 'pipe', 'ignore'] },
  );
  return out
    .split(/\r?\n/)
    .map((line) => line.trim().split(' '))
    .filter(([, name, at]) => /^(?:bash|sh|cmd|pwsh|powershell)\.exe$/i.test(name ?? '') && Number(at) >= since)
    .map(([id]) => Number(id));
}
function stopShells(d: Delivery) {
  const shells = leftoverShells(d.session, d.created);
  for (const pid of shells)
    spawnSync(join(process.env.SystemRoot!, 'System32', 'taskkill.exe'), ['/T', '/F', '/PID', String(pid)], {
      windowsHide: true,
      stdio: 'ignore',
      timeout: 8000,
    });
  return shells.length ? leftoverShells(d.session, d.created).length : 0;
}
// Ask the native session to stop this delivery and report what is actually true. Zero inference.
// "ended" is only returned when no turn, queue item or shell of this delivery can still run.
export async function settle(
  s: Store,
  g: Goal,
): Promise<{ ended: boolean; reason: string; usage?: Usage | null; unstarted?: boolean }> {
  const d = g.p.delivery!,
    cwd = d.cwd ?? (g.p.checkout ? g.repo : treePath(s.home, g.p.key));
  if (d.provider === 'claude') {
    const box = mailbox(s.home);
    const receipt = box.receipt(d, cwd);
    const open = agents().some((a) => a.sessionId === d.session);
    const over = receipt && !['claimed', 'started'].includes(receipt.state);
    if (!over) box.cancel(d.key);
    if (!over && open && (receipt || Date.now() < d.expires + 3000))
      return { ended: false, reason: 'Claude is still working. Stop requested, or press Stop in the panel' };
    if (open && stopShells(d))
      return { ended: false, reason: 'a shell command started by this turn is still running in the Claude session' };
    return { ended: true, reason: 'confirmed stopped', usage: claudeUsage(receipt?.usage) };
  }
  const rpc = await server(s.home);
  try {
    const item = await queued(rpc, d);
    if (item) await rpc.call('thread/queue/delete', { threadId: d.session, queuedSubmissionId: item.id });
    const t = await readThread(rpc, d.session, cwd);
    const turn = findTurn(t, d.key);
    if (!turn)
      return item || d.owner || Date.now() > d.expires + 15000
        ? { ended: true, reason: 'removed before it started', unstarted: true }
        : { ended: false, reason: 'waiting for the Codex queue' };
    if (await turnOver(turn, !d.owner, () => panelOwner(rpc, d.session)))
      return { ended: true, reason: 'confirmed stopped', usage: codexCounters(t, turn.id).usage };
    // Only the window that owns the thread can stop it. When no window does, nothing is running.
    if ((await panelOwner(rpc, d.session)) === 'closed')
      return { ended: true, reason: 'Codex window closed during the turn', usage: codexCounters(t, turn.id).usage };
    if (d.owner) return { ended: false, reason: 'the Hub is stopping its turn in the Codex session' };
    return { ended: false, reason: 'Codex is still working. Press Stop in the Codex panel, the Hub continues by itself' };
  } finally {
    rpc.close();
  }
}
async function observe(s: Store, g: Goal, r: Request, d: Delivery, rpc?: Rpc, restored = false): Promise<Turn | Wait> {
  const session = d.session,
    cwd = d.cwd ?? r.tree;
  let missing = 0,
    last = '';
  const progress = (stage: string, count = 0) => {
    if (last === stage + count) return;
    last = stage + count;
    s.record(g, 'progress', { attempt: d.attempt, stage, count });
  };
  let shown = '';
  const tell = (reason: string) => {
    if (shown === reason) return;
    shown = reason;
    s.tx(() => {
      const live = s.goal(g.id);
      if (live.owner === g.owner && active.includes(live.state)) s.save(live, { state: live.state, reason });
    });
  };
  for (;;) {
    if (r.signal.aborted || Date.now() >= r.deadline) throw Error('cancelled or expired');
    if (rpc) {
      const t = await recentTurns(rpc, session, cwd),
        turn = findTurn(t, d.key);
      if (turn) {
        progress('started', turn.items.length);
        // A lost Hub process left the session with the Hub's turn settings. Put its own back first.
        let unrestored = false;
        if (d.owner && d.native && !restored)
          await restoreSettings(rpc, d.native).catch(() => (unrestored = true));
        // The user may add to this turn or start the next one. The Hub reads only its own turn.
        if (await turnOver(turn, !d.owner, () => panelOwner(rpc, session))) {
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
            failure: unrestored
              ? 'the Codex session settings could not be restored after a lost Hub process, check approval and permissions in the panel'
              : turn.status !== 'completed'
                ? 'native turn ' + turn.status
                : undefined,
          };
        }
        // In owner mode the turn ran in the Hub's own process, which has ended. Never run it again.
        if (d.owner) {
          return {
            session,
            items: {},
            report: '',
            ...codexCounters(t, turn.id),
            failure:
              'native turn stopped when the Hub process ended' +
              (unrestored ? '. The session settings could not be restored, check approval and permissions in the panel' : ''),
          };
        }
      } else if (d.owner) {
        // The user message carries the delivery key. Without it no inference started.
        return wait('the Hub could not start the turn in the Codex session', true);
      } else {
        const item = await queued(rpc, d);
        if (item) {
          missing = 0;
          progress('queued');
          if (Date.now() >= d.expires) {
            await rpc.call('thread/queue/delete', { threadId: session, queuedSubmissionId: item.id });
            if (!findTurn(await readThread(rpc, session, cwd), d.key))
              return wait('the open Codex window did not take the task. It may be busy, closing, or still running an older Codex until it is reloaded', true);
          }
        } else {
          missing ||= Date.now();
          if (Date.now() - missing > 15000) throw Error('prompt removed from the Codex queue');
        }
      }
    } else {
      const receipt = mailbox(s.home).receipt(d, cwd);
      if (receipt) progress(receipt.state, receipt.steps ?? 0);
      if (receipt?.state === 'started') {
        const now = mailbox(s.home).live(cwd).find((v) => v.session === session)?.status;
        tell(now === 'waiting' ? 'waiting for the user to approve or answer in the Claude panel' : 'working in the Claude panel');
      }
      if (receipt?.state === 'done') {
        // A command left in the background would keep changing files during verification
        // and later wake the model again. The turn is over, so its shells end with it.
        const left = stopShells(d);
        if (left) s.record(g, 'maintenance', { action: 'background commands still running', count: left });
        return {
          session,
          items: { turn: 1, ...(Number.isSafeInteger(receipt.steps) ? { steps: receipt.steps } : {}) },
          report: redact(receipt.answer),
          usage: claudeUsage(receipt.usage),
          total: null,
          failure: receipt.reason !== 'answer' ? 'Claude turn ' + receipt.reason : undefined,
        };
      }
      // Refused means the mod stopped before any model request, so trying again is safe.
      if (receipt?.state === 'refused') return wait('Claude panel: ' + receipt.reason, true);
      if (receipt?.state === 'held') throw Error('Claude panel: ' + receipt.reason);
      if (receipt?.state !== 'started' && Date.now() >= d.expires) {
        mailbox(s.home).cancel(d.key);
        if (!receipt) return wait('the open Claude session did not take the task', true);
        throw Error('mailbox delivery expired');
      }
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
  dispatch: (d: Delivery, step: Step) => void,
  record: (turn: Turn) => void,
) {
  const provider = r.step.runtime,
    cwd = r.cwd ?? r.tree;
  let committing = false,
    owner = false,
    native: ReturnType<typeof nativeSettings> | undefined,
    step = r.step;
  let rpc: Rpc | undefined,
    d = g.p.delivery;
  try {
    if (provider === 'codex') rpc = await server(s.home);
    if (!d) {
      if (
        provider === 'claude' &&
        !claudeRows(s.home, cwd).some((v) => v.session === session && v.status === 'idle')
      )
        return wait('open the bound Claude session with bridge enabled and wait until idle');
      if (rpc) {
        const row = codexRows(cwd).find((v) => v.session === session);
        if (!row) return wait('unknown or wrong Codex workspace');
        const issue = compatible(row, r.step);
        if (issue) return wait(issue);
      }
      const { snapshot } = await gate(r.step, r.tree, r.dir, r.cap, r.signal, r.web);
      audit(snapshot);
      if (snapshot.state !== 'READY') return snapshot;
      if (rpc) {
        const t = await readThread(rpc, session, cwd);
        if (t.turns.length && !finished(t.turns.at(-1)))
          return wait('Codex busy or incomplete turn');
        // A window that holds the session runs the task from the session's queue, live in its panel
        // (Codex 0.180 and later, older versions are waited for). When no window holds it, the Hub
        // runs the turn itself in the same session. A holding window is never bypassed.
        if ((await rpc.call('thread/queue/list', { threadId: session })).data.length)
          return wait('the Codex session has queued messages');
        // Read the session's own settings before the turn. They are stored with the delivery so
        // that even a lost Hub process can put them back.
        try {
          native = nativeSettings(session, await rpc.call('thread/resume', { threadId: session, excludeTurns: true }));
        } catch (e) {
          if (!(e instanceof Error && e.message === 'active writer')) throw e;
          if (!queueRuns(snapshot.version))
            return wait(
              'a VS Code window holds this Codex session. Close that window, or wait until it no longer holds the session. The Hub then runs the task in the same session and it appears in its history',
            );
        }
        // The resume above holds the thread on this connection. Release it for the turn.
        if (native) {
          // Without a window nobody can answer. These two sessions would need an answer.
          if (r.step.role === 'implement' && readOnlySession(native) && !(hubMade(s, session) && same(cwd, r.tree)))
            return wait('this Codex session is set to read-only. Allow edits in its permission menu, or open it so you can approve them');
          if (!['never', 'on-request', 'on-failure'].includes(native.approvalPolicy))
            return wait('this Codex session asks before commands. Open it in VS Code so you can answer, the Hub then sends the task there');
          rpc.close();
          rpc = undefined;
          owner = true;
        }
        const row = codexRows(cwd).find((v) => v.session === session);
        if (!row) return wait('workspace or Codex session metadata missing');
        const issue = compatible(row, r.step);
        if (issue) return wait(issue);
        step = adopt(r.step, row);
      } else {
        const rows = claudeRows(s.home, cwd).filter((row) => row.session === session);
        if (rows.length !== 1) return wait('open the bound Claude session with bridge enabled');
        const row = rows[0];
        if (row.status !== 'idle') return wait('Claude session busy');
        step = adopt(r.step, row);
        if (!models.claude.includes(step.model) || row.model !== step.model)
          return wait('Claude session uses ' + row.model + ', expected ' + (r.step.keep?.model ? models.claude.join(' or ') : step.model));
        // Its hook knows only the models of its time.
        if (row.bridge < 6 && !/-5-5$/.test(step.model))
          return wait('this VS Code window still runs the older Hub bridge, which does not know ' + step.model + '. Reload the window, the session stays');
        // A window opened before 0.6.1 still runs the hook that refuses everything from 80%.
        if (row.bridge === 4) {
          if (Math.max(snapshot.fiveHour ?? 0, snapshot.weekly ?? 0) >= 80)
            return wait('this VS Code window still runs the older Hub bridge, which stops at 80% quota. Reload the window, then goal resume');
          r = { ...r, cap: Math.min(r.cap, 80) };
        }
        mailbox(s.home).prune();
      }
      const created = Date.now();
      const delivery = {
        attempt,
        provider,
        session,
        cwd,
        created,
        // A queued Codex message waits its turn in the open panel, where the user sees it and can
        // remove it. That also covers a turn of their own that is still running.
        expires: Math.min(created + (provider === 'codex' && !owner ? 300000 : 45000), r.deadline),
        key: randomUUID(),
        nonce: randomUUID(),
        ...(owner ? { owner, native } : {}),
      };
      r.signal.throwIfAborted();
      committing = true;
      // The bridge cannot read the effort of the open session. Record that instead of a guess.
      const own = provider === 'claude' && r.step.keep?.effort;
      dispatch(delivery, own ? { ...step, effort: 'session' as Step['effort'] } : step);
      d = delivery;
      if (Date.now() >= d.expires) throw Error('delivery expired before enqueue');
      // Codex carries the key as clientUserMessageId, so its session gets the prompt without it.
      if (owner)
        await runCodex({ ...r, tree: cwd, step, key: d.key, native, mode: 'resume', parent: { id: session, usage: none, step } });
      else if (provider === 'codex') await enqueue(rpc!, session, r.prompt, d.key);
      else
        mailbox(s.home).send({
          ...d,
          text: '[VMax ' + d.key + ']\n' + r.prompt,
          cwd,
          cap: r.cap,
          fiveHour: snapshot.fiveHour,
          weekly: snapshot.weekly,
          model: step.model,
          effort: r.step.keep?.effort ? null : step.effort,
          ...sessionScope({ ...s.project(g.project), repo: r.tree }, cwd, g.p.rights.write, g.p.rights.protected),
          readOnly: r.step.role !== 'implement',
          web: r.web,
        });
    }
    if (provider === 'codex' && !rpc) rpc = await server(s.home);
    const result = await observe(s, g, r, d, rpc, owner);
    if (!('state' in result)) record(result);
    return result;
  } catch (e) {
    if (committing && !d) throw e;
    if (!d) return wait('panel capability unavailable. Verify version, workspace and ownership');
    throw e;
  } finally {
    rpc?.close();
  }
}
