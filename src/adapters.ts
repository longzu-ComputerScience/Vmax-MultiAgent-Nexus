import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, dirname, delimiter, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createInterface } from 'node:readline';
import { z } from 'zod';
import { inside, redact, type Step } from './policy.ts';

// Where headless Claude renders previews. The sandboxed shell may write to the temporary folder,
// but Claude's own Read and Write tools only get this one folder of it, so it can look at what it rendered.
export function scratch(tree: string) {
  return join(tmpdir(), 'vmax-' + createHash('sha256').update(resolve(tree).toLowerCase()).digest('hex').slice(0, 12));
}
// Build from scratch. In particular, no inherited API keys, proxies, NODE_OPTIONS,
// alternate model endpoints, CODEX_HOME, Git variables or runtime overrides.
export function cleanEnv(tools: string[] = []) {
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    'USERPROFILE',
    'SystemRoot',
    'WINDIR',
    'LOCALAPPDATA',
    'APPDATA',
    'TEMP',
    'TMP',
    'ProgramFiles',
    'ProgramData',
    'SystemDrive',
    'USERNAME',
    'HOME',
  ])
    if (process.env[key]) env[key] = process.env[key];
  const win = process.platform === 'win32';
  const dirs = win
    ? [
        join(env.SystemRoot!, 'System32'),
        join(env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0'),
        join(env.ProgramFiles!, 'Git', 'cmd'),
        dirname(process.execPath),
        join(env.LOCALAPPDATA!, 'Programs', 'Python', 'Python312'),
      ]
    : ['/usr/bin', '/bin'];
  env.PATH = [...dirs.filter(existsSync), ...tools].join(delimiter);
  env.PYTHONDONTWRITEBYTECODE = '1';
  env.PYTEST_ADDOPTS = '-p no:cacheprovider';
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = win ? 'NUL' : '/dev/null';
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_ALLOW_PROTOCOL = '';
  env.GIT_CONFIG_COUNT = '2';
  env.GIT_CONFIG_KEY_0 = 'core.hooksPath';
  env.GIT_CONFIG_VALUE_0 = win ? 'NUL' : '/dev/null';
  env.GIT_CONFIG_KEY_1 = 'core.fsmonitor';
  env.GIT_CONFIG_VALUE_1 = 'false';
  return env;
}
// child.kill() ends one process on Windows. Shells, servers and tests started by an agent
// would keep running and writing after a Goal is reported as stopped.
export function killTree(child: ChildProcess) {
  if (process.platform === 'win32' && child.pid && child.exitCode === null)
    spawnSync(join(process.env.SystemRoot!, 'System32', 'taskkill.exe'), ['/T', '/F', '/PID', String(child.pid)], {
      windowsHide: true,
      stdio: 'ignore',
      timeout: 8000,
    });
  child.kill();
}
// After a runner crash its provider process can still be working. Stop it only when the pid,
// name and start time prove it is the one the Hub started. True means nothing is left running.
export function reap(child: { pid: number; at: number }) {
  if (process.platform !== 'win32' || !Number.isSafeInteger(child.pid)) return false;
  const shell = (script: string) =>
    execFileSync(
      join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { encoding: 'utf8', windowsHide: true, timeout: 12000, stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim();
  const find = () => {
    const [name, at] = shell(
      '$p = Get-Process -Id ' +
        child.pid +
        ' -ErrorAction SilentlyContinue; if ($p) { $p.ProcessName + " " + ([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds() }; exit 0',
    ).split(' ');
    return /^(?:claude|codex|node)$/i.test(name) && Math.abs(Number(at) - child.at) < 5000;
  };
  try {
    if (!find()) return true;
    spawnSync(join(process.env.SystemRoot!, 'System32', 'taskkill.exe'), ['/T', '/F', '/PID', String(child.pid)], {
      windowsHide: true,
      stdio: 'ignore',
      timeout: 8000,
    });
    return !find();
  } catch {
    return false;
  }
}
const found: Partial<Record<'codex' | 'claude', { path: string; version: string }>> = {};
export function discover(provider: 'codex' | 'claude') {
  const known = found[provider];
  return known && existsSync(known.path) ? known : (found[provider] = locate(provider));
}
function locate(provider: 'codex' | 'claude') {
  const root = join(homedir(), '.vscode', 'extensions');
  const codex = provider === 'codex';
  const prefix = codex ? 'openai.chatgpt-' : 'anthropic.claude-code-';
  const bins = (existsSync(root) ? readdirSync(root) : [])
    .filter((dir) => dir.startsWith(prefix) && /^\d+\.\d+\.\d+-win32-x64$/.test(dir.slice(prefix.length)))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
    .map((dir) =>
      join(root, dir, codex ? 'bin/windows-x86_64/codex.exe' : 'resources/native-binary/claude.exe'),
    );
  if (!codex) bins.push(join(homedir(), '.local', 'bin', 'claude.exe'));
  for (const path of bins.filter(existsSync)) {
    const version = execFileSync(path, ['--version'], {
      env: cleanEnv(),
      encoding: 'utf8',
      timeout: 4000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    if (/\d+\.\d+\.\d+/.test(version)) return { path, version };
  }
  throw Error(provider + ' official Windows runtime missing');
}
const windowSchema = z.object({
  usedPercent: z.number().min(0).max(100),
  windowDurationMins: z.int(),
  resetsAt: z.int().positive(),
});
const limitsSchema = z.object({
  limitId: z.literal('codex').nullable().optional(),
  planType: z.string(),
  primary: windowSchema,
  secondary: windowSchema,
  rateLimitReachedType: z.string().nullable(),
  spendControlReached: z.boolean(),
  credits: z.object({
    hasCredits: z.literal(false),
    unlimited: z.literal(false),
    balance: z.union([z.null(), z.literal('0'), z.literal(0)]).transform(() => null),
  }),
});
export type Snapshot = {
  state: 'READY' | 'BLOCKED' | 'WAITING_QUOTA';
  reason: string;
  reset?: number;
  plan?: string;
  fiveHour?: number;
  weekly?: number;
  windows?: { kind: string; percent: number; reset: number }[];
  version?: string;
  at: number;
  // The provider gave no usable answer. Says nothing about the account, so it may be read again.
  unread?: boolean;
};
export function quota(account: unknown, limits: unknown, maxUsage: number): Snapshot {
  const a = z
    .object({
      account: z.object({
        type: z.literal('chatgpt'),
        planType: z.enum(['team', 'plus', 'pro', 'business', 'enterprise']),
      }),
    })
    .safeParse(account);
  const q = z
    .object({
      ordinaryUsageAllowed: z.boolean(),
      rateLimits: limitsSchema,
      rateLimitsByLimitId: z.record(z.string(), z.unknown()).nullable().optional(),
    })
    .safeParse(limits);
  const at = Date.now();
  const blocked: Snapshot = { state: 'BLOCKED', reason: 'unknown subscription, billing or credits', at };
  if (!a.success)
    return { ...blocked, reason: 'ChatGPT authentication with supported subscription required' };
  if (!q.success)
    return {
      ...blocked,
      reason: blocked.reason + ' at ' + q.error.issues.map((i) => i.path.join('.')).join(', '),
    };
  const r = q.data.rateLimits,
    map = q.data.rateLimitsByLimitId;
  if (map) {
    const bucket = limitsSchema.safeParse(map.codex);
    if (!bucket.success || JSON.stringify(bucket.data) !== JSON.stringify(r))
      return { ...blocked, reason: 'Codex quota bucket inconsistent' };
  }
  if (
    r.planType !== a.data.account.planType ||
    r.primary.windowDurationMins !== 300 ||
    r.secondary.windowDurationMins !== 10080 ||
    [r.primary, r.secondary].some(
      (w) => w.resetsAt * 1000 <= at || w.resetsAt * 1000 > at + (w.windowDurationMins + 60) * 60000,
    ) ||
    !(maxUsage > 0 && maxUsage <= 100)
  )
    return { ...blocked, reason: 'unknown quota windows or plan mismatch' };
  const stats = {
    at,
    windows: [r.primary, r.secondary].map((w, i) => ({
      kind: i ? 'weekly' : 'session',
      percent: w.usedPercent,
      reset: w.resetsAt * 1000,
    })),
    plan: r.planType,
    fiveHour: r.primary.usedPercent,
    weekly: r.secondary.usedPercent,
  };
  const high = [r.primary, r.secondary].filter((w) => w.usedPercent >= maxUsage);
  if (
    r.spendControlReached ||
    !q.data.ordinaryUsageAllowed ||
    r.rateLimitReachedType !== null ||
    high.length
  ) {
    const reset = Math.max(...high.map((w) => w.resetsAt * 1000), at + 60000);
    return {
      ...stats,
      state: 'WAITING_QUOTA',
      reason: 'ordinary usage unavailable or usage threshold reached',
      reset,
    };
  }
  return { ...stats, state: 'READY', reason: 'ChatGPT, ordinary usage allowed, no credits' };
}

const locked = [
  '-c',
  'model_provider="openai"',
  '-c',
  'chatgpt_base_url="https://chatgpt.com/backend-api"',
  '-c',
  'forced_login_method="chatgpt"',
  ...['apps', 'plugins', 'remote_control', 'hooks'].flatMap((k) => ['--disable', k]),
];
export async function preflight(
  bin: ReturnType<typeof discover>,
  cwd: string,
  maxUsage: number,
  signal?: AbortSignal,
) {
  const child = spawn(bin.path, ['app-server', ...locked], {
    env: cleanEnv(),
    cwd,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const lines = createInterface({ input: child.stdout });
  const failure = new Error('Codex account/quota preflight unavailable');
  const abort = () => killTree(child);
  // The provider's routing and quota calls were seen taking 25 seconds.
  const timeout = setTimeout(abort, 45000);
  signal?.addEventListener('abort', abort, { once: true });
  child.stdin.on('error', abort);
  const iterator = lines[Symbol.asyncIterator]();
  const send = (data: object) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n');
  async function read(
    id: number,
    method: 'initialize' | 'account/read' | 'account/rateLimits/read',
    params: object = {},
  ) {
    send({ id, method, params });
    while (true) {
      const { value, done } = await iterator.next();
      if (done) throw failure;
      const msg = JSON.parse(value);
      if (msg.method && msg.id !== undefined) throw failure;
      if (msg.id === id) {
        if (msg.error) throw failure;
        return msg.result;
      }
    }
  }
  try {
    await new Promise<void>((resolve, reject) => {
      child.once('error', () => reject(failure));
      child.once('spawn', resolve);
    });
    await read(1, 'initialize', { clientInfo: { name: 'vmax-hub', version: '0.7.0' } });
    send({ method: 'initialized' });
    const a = await read(2, 'account/read');
    const limits = a?.account?.type === 'chatgpt' ? await read(3, 'account/rateLimits/read') : null;
    return { ...quota(a, limits, maxUsage), version: bin.version };
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
    lines.close();
    killTree(child);
  }
}

export type Usage = {
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  reasoning_output_tokens?: number;
  cache_write_input_tokens?: number;
};
const count = z.int().nonnegative();
export const usageSchema = z
  .object({
    input_tokens: count,
    cached_input_tokens: count,
    output_tokens: count,
    reasoning_output_tokens: count.optional(),
    cache_write_input_tokens: count.optional(),
  })
  .refine(
    (u) => u.cached_input_tokens <= u.input_tokens && (u.reasoning_output_tokens ?? 0) <= u.output_tokens,
  );
export type Session = { id: string; usage: Usage; step: Step };
export type Request = {
  // Where the native session is open, when that is not the tree the task is about.
  cwd?: string;
  tree: string;
  dir: string;
  step: Step;
  mode: 'new' | 'resume' | 'fork';
  parent?: Session;
  prompt: string;
  // Stored as the user message's client id, so a lost turn is found again and never repeated.
  key?: string;
  // Codex: the resumed session's own settings, put back after the turn.
  native?: Record<string, unknown>;
  tools: string[];
  web: boolean;
  cap: number;
  deadline: number;
  signal: AbortSignal;
  spawned?: (pid: number | undefined) => void;
};
export type Turn = {
  session?: string;
  usage: Usage | null;
  total: Usage | null;
  report: string;
  failure?: string;
  items: Record<string, number>;
};
export function account(total: Usage | null, base?: Usage): Usage | null {
  if (!total) return null;
  if (!base) return total.input_tokens || total.output_tokens ? total : null;
  const delta: Record<string, number> = {};
  for (const key of Object.keys(total) as (keyof Usage)[]) {
    if (base[key] === undefined) continue;
    delta[key] = total[key]! - base[key]!;
  }
  const u = usageSchema.safeParse(delta);
  return u.success && (u.data.input_tokens > 0 || u.data.output_tokens > 0) ? u.data : null;
}
// Standard credits per 1M input / cached / output, https://learn.chatgpt.com/docs/pricing (2026-12-16).
export const rates: Record<string, number[]> = {
  'gpt-6.2-sol': [50, 2.5, 250],
  'gpt-6-luna': [2.5, 0.25, 12.5],
};
export function weighted(model: string, u: Usage | null) {
  if (!u || !Object.hasOwn(rates, model)) return null;
  const [i, c, o] = rates[model];
  return Math.round(
    u.input_tokens - u.cached_input_tokens + (u.cached_input_tokens * c + u.output_tokens * o) / i,
  );
}
export function codexArgs(r: Request) {
  const args = [
    'exec',
    '--ignore-user-config',
    '--json',
    '-s',
    r.step.role === 'implement' ? 'workspace-write' : 'read-only',
    ...locked,
    '-m',
    r.step.model,
    '-c',
    'model_reasoning_effort="' + r.step.effort + '"',
    '-c',
    'service_tier="default"',
    '-c',
    'approval_policy="never"',
    '-c',
    'windows.sandbox="elevated"',
    '-c',
    'web_search="' + (r.web ? 'cached' : 'disabled') + '"',
    '-C',
    r.tree,
  ];
  if (r.step.role === 'review') args.push('--ephemeral');
  if (r.mode !== 'new') args.push(r.mode, r.parent!.id);
  return [...args, '-'];
}
export async function stream(
  bin: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
  input: string,
  signal: AbortSignal,
  ms: number,
  onEvent: (e: any) => void,
  interactive = false,
  spawned?: Request['spawned'],
) {
  signal.throwIfAborted();
  const child = spawn(bin, args, { env, cwd, windowsHide: true, stdio: 'pipe' });
  spawned?.(child.pid);
  let failure = '',
    bytes = 0;
  const stop = (reason: string) => {
    failure ||= reason;
    killTree(child);
  };
  const abort = () => stop('cancelled');
  const timer = setTimeout(() => stop('runtime timeout'), Math.max(1, ms));
  signal.addEventListener('abort', abort, { once: true });
  child.stderr.resume();
  child.stdin.on('error', () => stop('runtime input failed'));
  child.stdout.on('data', (chunk) => {
    bytes += chunk.length;
    if (bytes > 64 * 1024 * 1024) stop('provider stream too large');
  });
  const lines = createInterface({ input: child.stdout });
  lines.on('line', (line) => {
    try {
      const e = JSON.parse(line);
      if (typeof e.type !== 'string') throw Error();
      onEvent(e);
      if (interactive && e.type === 'result') child.stdin.end();
    } catch {
      stop('invalid or unsafe provider event');
    }
  });
  try {
    const done = new Promise<number | null>((resolve) => {
      child.once('error', () => resolve(null));
      child.once('close', resolve);
    });
    if (interactive) child.stdin.write(input);
    else child.stdin.end(input);
    const code = await done;
    return failure || (code !== 0 ? 'provider exit ' + code : '');
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    lines.close();
  }
}
async function codex(bin: string, r: Request): Promise<Turn> {
  let session: string | undefined,
    report = '',
    total: Usage | null = null,
    failure = '',
    turns = 0;
  const items: Record<string, number> = Object.create(null);
  const error = await stream(
    bin,
    codexArgs(r),
    cleanEnv(r.tools),
    r.tree,
    r.prompt,
    r.signal,
    r.deadline - Date.now(),
    (e) => {
      if (e.type === 'thread.started') {
        if (session) throw Error();
        session = z.uuid().parse(e.thread_id);
      }
      if (e.type === 'item.completed') {
        const type = e.item.type;
        items[type] = (items[type] ?? 0) + 1;
        if (type === 'agent_message') report = redact(z.string().parse(e.item.text));
      }
      if (e.type === 'turn.completed') {
        turns++;
        total = usageSchema.safeParse(e.usage).data ?? null;
      }
      if (e.type === 'turn.failed' || e.type === 'error') {
        if (e.usage) total = usageSchema.safeParse(e.usage).data ?? null;
        failure = 'Codex provider error';
      }
    },
    false,
    r.spawned,
  );
  const usage = account(total, r.parent?.usage);
  if (
    !session ||
    turns !== 1 ||
    !report ||
    !usage ||
    (r.mode === 'resume' && session !== r.parent?.id) ||
    (r.mode === 'fork' && session === r.parent?.id)
  )
    failure ||= 'incomplete Codex turn or inconsistent session counters';
  return { session, usage, total, report, items, failure: error || failure || undefined };
}
// The check asks the provider for account state and runs no inference, so reading it again is
// free. Only an unreadable answer is retried. A clear refusal returns a snapshot and stands.
export async function readable<T>(read: () => Promise<T>, signal: AbortSignal, waits = [2000, 8000]) {
  for (let i = 0; ; i++)
    try {
      return await read();
    } catch (e) {
      if (i >= waits.length || signal.aborted) throw e;
      await delay(waits[i], undefined, { signal });
    }
}
export async function gate(
  step: Step,
  tree: string,
  dir: string,
  cap: number,
  signal: AbortSignal,
  web = false,
  tools: string[] = [],
) {
  try {
    const bin = discover(step.runtime);
    const snapshot = await readable(async () => {
      const seen =
        step.runtime === 'codex'
          ? await preflight(bin, dir, cap, signal)
          : await (await import('./claude.ts')).preflightClaude(bin, tree, step, web, cap, signal, tools);
      if ((seen as Snapshot).unread) throw Error(seen.reason);
      return seen;
    }, signal);
    return { bin, snapshot };
  } catch {
    return {
      snapshot: {
        state: 'WAITING_QUOTA',
        unread: true,
        at: Date.now(),
        reset: Date.now() + 60000,
        reason: step.runtime + ' account and quota could not be read. Nothing was sent',
      } as Snapshot,
    };
  }
}
export async function infer(
  r: Request,
  audit: (s: Snapshot, after?: boolean) => void,
  dispatch: () => void,
  usage: (t: Turn) => void,
): Promise<Turn | Snapshot> {
  if (inside(tmpdir(), r.tree)) throw Error('use a private Hub home outside shared temporary storage');
  const { bin, snapshot } = await gate(r.step, r.tree, r.dir, r.cap, r.signal, r.web, r.tools);
  audit(snapshot);
  if (snapshot.state !== 'READY' || !bin) return snapshot;
  r.signal.throwIfAborted();
  if (
    r.step.runtime === 'claude' &&
    r.parent &&
    (await import('./bridge.ts')).agents().some((a) => a.sessionId === r.parent!.id)
  )
    throw Error('Claude session already open. Close the panel before headless resume');
  dispatch();
  const result =
    r.step.runtime === 'codex'
      ? r.step.role === 'review'
        ? await codex(bin.path, r)
        : await (await import('./codex-server.ts')).runCodex(r)
      : await (await import('./claude.ts')).inferenceClaude(bin.path, r);
  usage(result);
  return result;
}
