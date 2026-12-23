import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import { join, resolve, normalize, toNamespacedPath } from 'node:path';
import { realpathSync, readFileSync, readdirSync, lstatSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { cleanEnv, discover, killTree, usageSchema, account, type Request, type Turn, type Usage } from './adapters.ts';
import { inside, redact, type Step } from './policy.ts';

export const uuid = (id: unknown) => z.uuid().parse(id);
export const same = (a: string, b: string) =>
  normalize(a.replace(/^\\\\\?\\/, '')).toLowerCase() === normalize(b.replace(/^\\\\\?\\/, '')).toLowerCase();
const content = (text: string) => [{ type: 'text', text, text_elements: [] }];
export async function server(
  cwd: string,
  tools: string[] = [],
  event?: (m: any) => void,
  spawned?: Request['spawned'],
  // A turn in the user's own session keeps the apps, plugins and hooks they set up.
  native = false,
) {
  const bin = discover('codex');
  const child = spawn(
    bin.path,
    [
      'app-server',
      '-c',
      'chatgpt_base_url="https://chatgpt.com/backend-api"',
      '-c',
      'forced_login_method="chatgpt"',
      '-c',
      'model_provider="openai"',
      '-c',
      'windows.sandbox="elevated"',
      ...(native ? ['remote_control'] : ['apps', 'plugins', 'remote_control', 'hooks']).flatMap((k) => ['--disable', k]),
    ],
    { cwd, env: cleanEnv(tools), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] },
  );
  spawned?.(child.pid);
  let n = 0,
    closed = false;
  const pending = new Map<number, (e: any) => void>();
  const send = (obj: object) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n');
  const close = () => {
    closed = true;
    killTree(child);
    for (const f of pending.values()) f({ error: { message: 'app-server closed' } });
  };
  child.once('error', close);
  child.once('close', close);
  child.stdin.on('error', close);
  createInterface({ input: child.stdout }).on('line', (line) => {
    try {
      const m = JSON.parse(line);
      if (m.method && m.id !== undefined) {
        send({ id: m.id, error: { code: -32601, message: 'interactive request unsupported' } });
        return;
      }
      if (m.method) event?.(m);
      else pending.get(m.id)?.(m);
    } catch {
      close();
    }
  });
  const call = (method: string, params: object = {}) =>
    new Promise<any>((ok, bad) => {
      if (closed) return bad(Error('Codex app-server unavailable'));
      const id = ++n;
      const timer = setTimeout(() => {
        close();
        bad(Error(method + ' timeout'));
      }, 18000);
      pending.set(id, (m) => {
        pending.delete(id);
        clearTimeout(timer);
        if (m.error)
          bad(Error(/active writer/i.test(m.error.message) ? 'active writer' : method + ' unavailable'));
        else ok(m.result);
      });
      send({ id, method, params });
    });
  try {
    await call('initialize', {
      clientInfo: { name: 'vmax-hub', version: '0.6.0' },
      capabilities: { experimentalApi: true },
    });
    send({ method: 'initialized' });
  } catch (e) {
    close();
    throw e;
  }
  return {
    call,
    close,
    version: bin.version,
    get closed() {
      return closed;
    },
  };
}
export type Rpc = Awaited<ReturnType<typeof server>>;
export async function createThread(s: Rpc, cwd: string, step: Step, name: string, web = false, write = false) {
  // A write-enabled thread/start would silently persist a trust entry, so every thread starts
  // read-only. A settings update afterwards leaves the user's config untouched (checked on 0.180).
  const t = await s.call('thread/start', {
    cwd,
    model: step.model,
    modelProvider: 'openai',
    sandbox: 'read-only',
    approvalPolicy: 'on-request',
    serviceTier: 'default',
    config: { model_reasoning_effort: step.effort, web_search: web ? 'cached' : 'disabled' },
  });
  const threadId = uuid(t.thread.id);
  if (t.model !== step.model || t.sandbox?.type !== 'readOnly' || !same(t.cwd, cwd))
    throw Error('Codex startup profile mismatch');
  await s.call('thread/name/set', { threadId, name });
  await s.call('thread/settings/update', {
    threadId,
    model: step.model,
    effort: step.effort,
    serviceTier: 'default',
    // A sandboxPolicy set here is lost when another process opens the thread, a profile is not.
    ...(write ? { permissions: ':workspace' } : {}),
  });
  return threadId;
}
// The thread's own approval, permissions, model and effort, as thread/resume reports them.
export function nativeSettings(threadId: string, t: any) {
  const profile = t.activePermissionProfile?.id;
  return {
    threadId,
    approvalPolicy: t.approvalPolicy,
    approvalsReviewer: t.approvalsReviewer,
    ...(typeof profile === 'string' ? { permissions: profile } : { sandboxPolicy: t.sandbox }),
    model: t.model,
    effort: t.reasoningEffort ?? undefined,
    serviceTier: t.serviceTier ?? null,
  };
}
// Hub sessions start read-only and get their access per turn. Any other setting was chosen in the
// session itself, Full Access included, and is used as it is.
export const readOnlySession = (v: { sandboxPolicy?: any; permissions?: unknown }) =>
  v.permissions === ':read-only' || (!v.permissions && v.sandboxPolicy?.type === 'readOnly');
export function turnAccess(own: Parameters<typeof readOnlySession>[0] | undefined, role: Step['role']) {
  if (own && !readOnlySession(own)) return {};
  return {
    sandboxPolicy:
      role === 'implement'
        ? {
            type: 'workspaceWrite',
            writableRoots: [],
            networkAccess: false,
            excludeTmpdirEnvVar: true,
            excludeSlashTmp: true,
          }
        : { type: 'readOnly', networkAccess: false },
  };
}
// Put a session's own settings back, also after a Hub process was lost during its turn.
export async function restoreSettings(s: Rpc, native: Record<string, unknown>) {
  await s.call('thread/resume', { threadId: native.threadId, excludeTurns: true }).catch((e: unknown) => {
    if (!(e instanceof Error && e.message === 'active writer')) throw e;
  });
  await s.call('thread/settings/update', native);
}
export async function runCodex(r: Request): Promise<Turn> {
  let restore: ReturnType<typeof nativeSettings> | undefined;
  let completed: any,
    report = '',
    total: Usage | null = null,
    threadId = '',
    turnId = '',
    failed = false;
  const items: Record<string, number> = Object.create(null);
  const s = await server(r.dir, r.tools, ({ method, params: p }) => {
    if (!p || p.threadId !== threadId || !threadId) return;
    if (method === 'turn/started') turnId = p.turn.id;
    if (method === 'turn/completed' && p.turn.id === turnId) completed = p.turn;
    if (method === 'error' && !p.willRetry) failed = true;
    if (method === 'item/completed' && p.turnId === turnId) {
      items[p.item.type] = (items[p.item.type] ?? 0) + 1;
      if (p.item.type === 'agentMessage') report = redact(p.item.text);
    }
    if (method === 'thread/tokenUsage/updated' && p.turnId === turnId) {
      const u = p.tokenUsage.total;
      total =
        usageSchema.safeParse({
          input_tokens: u.inputTokens,
          cached_input_tokens: u.cachedInputTokens,
          output_tokens: u.outputTokens,
          reasoning_output_tokens: u.reasoningOutputTokens,
          cache_write_input_tokens: u.cacheWriteInputTokens,
        }).data ?? null;
    }
  }, r.spawned, !!r.native);
  let failure = '';
  try {
    if (!r.parent)
      threadId = await createThread(
        s,
        r.tree,
        r.step,
        '[VMax] ' + r.prompt.split('\n')[0].slice(0, 72),
        r.web,
      );
    else {
      const id = uuid(r.parent.id);
      // Turn settings stay on a thread for later turns. A resumed thread keeps its own model and
      // permissions, read here and restored after the Hub's turn. A fork is a new read-only thread.
      const fork = r.mode === 'fork';
      const t = await s.call(
        fork ? 'thread/fork' : 'thread/resume',
        fork
          ? {
              threadId: id,
              cwd: r.tree,
              model: r.step.model,
              modelProvider: 'openai',
              serviceTier: 'default',
              sandbox: 'read-only',
              approvalPolicy: 'on-request',
              config: { web_search: r.web ? 'cached' : 'disabled' },
            }
          : { threadId: id, excludeTurns: true, ...(r.native ? {} : { config: { web_search: r.web ? 'cached' : 'disabled' } }) },
      );
      threadId = uuid(t.thread.id);
      if (!same(t.cwd, r.tree) || t.model !== r.step.model || !fork !== (id === threadId))
        throw Error('Codex resume mismatch');
      if (!fork) restore = (r.native as typeof restore) ?? nativeSettings(threadId, t);
    }
    r.signal.throwIfAborted();
    const out = await s.call('turn/start', {
      threadId,
      input: content(r.prompt),
      ...(r.key ? { clientUserMessageId: r.key } : {}),
      effort: r.step.effort,
      model: r.step.model,
      cwd: r.tree,
      // Nobody can answer a prompt here. The session's sandbox decides what is possible.
      approvalPolicy: 'never',
      ...(r.native ? {} : { serviceTier: 'default' }),
      ...turnAccess(restore, r.step.role),
    });
    turnId = uuid(out.turn.id);
    while (!completed && !s.closed) {
      if (r.signal.aborted || Date.now() >= r.deadline) {
        await s.call('turn/interrupt', { threadId, turnId }).catch(() => {});
        throw Error('Codex interrupted');
      }
      await delay(200);
    }
    if (failed || completed?.status !== 'completed' || !report) failure = 'Codex turn did not complete';
  } catch (e) {
    failure = e instanceof Error ? e.message : 'Codex failed';
  } finally {
    if (restore && turnId)
      await s.call('thread/settings/update', restore).catch(() => {
        failure ||= 'Codex session settings could not be restored after the turn';
      });
    s.close();
  }
  return {
    session: threadId || undefined,
    items,
    report,
    total,
    usage: account(total, r.parent?.usage),
    failure: failure || undefined,
  };
}
// The queue API omits permission settings. Read only the selected session metadata.
// No DB write or session takeover when this experimental schema is unavailable.
export function codexRows(cwd: string) {
  // Right after an app-server ended its index can be unreadable for a moment.
  for (let tries = 0; ; tries++)
    try {
      return readRows(cwd);
    } catch (e) {
      if (tries > 3 || (e as { code?: string }).code !== 'ERR_SQLITE_ERROR') throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    }
}
function readRows(cwd: string) {
  const root = join(homedir(), '.codex');
  const file = readdirSync(root)
    .filter((f) => /^state_\d+\.sqlite$/.test(f))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0];
  if (!file) throw Error('Codex session index not found');
  const db = new DatabaseSync(join(root, file), { readOnly: true });
  try {
    return db
      .prepare(
        `SELECT id,cwd,approval_mode,sandbox_policy,model,reasoning_effort,updated_at,tokens_used FROM threads
    WHERE archived=0 AND source='vscode' AND model_provider='openai' AND (cwd=? COLLATE NOCASE OR cwd=? COLLATE NOCASE) ORDER BY updated_at DESC`,
      )
      .all(cwd, toNamespacedPath(cwd))
      .map((row) => ({
        provider: 'codex' as const,
        session: uuid(row.id),
        cwd,
        updated: Number(row.updated_at) * 1000,
        model: row.model,
        effort: row.reasoning_effort,
        approval: row.approval_mode,
        policy: JSON.parse(String(row.sandbox_policy)),
        tokens: Number(row.tokens_used),
      }));
  } finally {
    db.close();
  }
}
export function codexAccess(policy: any, cwd: string) {
  if (['disabled', 'danger-full-access'].includes(policy?.type)) return 'full';
  if (policy?.type === 'workspace-write') return 'write';
  if (policy?.type === 'read-only') return 'read';
  if (
    policy?.type !== 'managed' ||
    policy.network !== 'restricted' ||
    policy.file_system?.type !== 'restricted' ||
    !Array.isArray(policy.file_system.entries)
  )
    return 'unknown';
  let writing = false;
  for (const entry of policy.file_system.entries) {
    if (['read', 'none'].includes(entry.access)) continue;
    if (entry.access !== 'write') return 'unknown';
    const p = entry.path;
    if (p?.type === 'special' && ['tmpdir', 'slash_tmp'].includes(p.value?.kind)) continue;
    if (
      (p?.type === 'special' && p.value?.kind === 'project_roots') ||
      (p?.type === 'path' && typeof p.path === 'string' && same(p.path, cwd))
    ) {
      writing = true;
      continue;
    }
    return 'unknown';
  }
  return writing ? 'write' : 'read';
}
export async function readThread(s: Rpc, threadId: string, cwd: string, includeTurns = true) {
  const { thread: t } = await s.call('thread/read', { threadId: uuid(threadId), includeTurns });
  if (
    t.id !== threadId ||
    !same(t.cwd, cwd) ||
    t.modelProvider !== 'openai' ||
    t.source !== 'vscode' ||
    t.ephemeral ||
    !Array.isArray(t.turns) ||
    t.environments?.some((e: any) => e.environmentId !== 'local' || !same(e.cwd, cwd))
  )
    throw Error('Codex thread or workspace mismatch');
  return t;
}
// Read a bounded page while observing long conversations. Older schemas use
// the same read-only thread/read call as dispatch. Never send anything on fallback.
export async function recentTurns(s: Rpc, id: string, cwd: string) {
  const meta = await readThread(s, id, cwd, false);
  try {
    const { data } = await s.call('thread/turns/list', {
      threadId: id,
      itemsView: 'full',
      limit: 5,
      sortDirection: 'desc',
      deferImages: true,
    });
    if (
      Array.isArray(data) &&
      data.length <= 5 &&
      data.every((v) => v.itemsView === 'full' && Array.isArray(v.items))
    )
      return { ...meta, turns: data.reverse() };
  } catch {
    if (s.closed) throw Error('Codex observer disconnected');
  }
  return readThread(s, id, cwd);
}
export async function panelOwner(s: Rpc, id: string) {
  if ((await s.call('thread/queue/list', { threadId: id })).data.length) return 'busy';
  try {
    await s.call('thread/resume', { threadId: id, excludeTurns: true });
  } catch (e) {
    if (e instanceof Error && e.message === 'active writer') return 'open';
    throw e;
  }
  return 'closed';
}
export async function enqueue(s: Rpc, threadId: string, text: string, key: string) {
  const result = await s.call('thread/queue/add', {
    threadId,
    input: content(text),
    clientUserMessageId: key,
  });
  if (!result?.queuedSubmission?.id) throw Error('unknown queue result');
}
export function codexCounters(t: any, turnId: string) {
  const unknown = { usage: null, total: null };
  try {
    const root = join(homedir(), '.codex', 'sessions'),
      path = resolve(t.path.replace(/^\\\\\?\\/, ''));
    if (
      !inside(root, path) ||
      !path.endsWith('-' + uuid(t.id) + '.jsonl') ||
      realpathSync(path) !== path ||
      lstatSync(path).size > 40 * 1024 * 1024
    )
      return unknown;
    let active = false,
      total: Usage | null = null,
      usage: Usage | null = null;
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      if (!line.includes('"event_msg"')) continue;
      const e = JSON.parse(line);
      if (e.type !== 'event_msg') continue;
      const p = e.payload;
      if (p.type === 'task_started') active = p.turn_id === turnId;
      if (active && p.type === 'task_complete') active = false;
      if (active && p.type === 'token_count' && p.info) {
        const u = usageSchema.parse(p.info.last_token_usage);
        const next = usageSchema.parse(p.info.total_token_usage);
        if (total && total.input_tokens === next.input_tokens && total.output_tokens === next.output_tokens)
          continue;
        total = next;
        if (!usage) usage = { ...u };
        else for (const k of Object.keys(u) as (keyof Usage)[]) usage[k] = (usage[k] ?? 0) + u[k]!;
      }
    }
    return { usage, total };
  } catch {
    return unknown;
  }
}
