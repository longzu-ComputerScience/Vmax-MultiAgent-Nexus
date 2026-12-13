import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { z } from 'zod';
import { schemas, type Role } from './contracts.ts';

// Build from scratch. In particular, no inherited API keys, proxies, NODE_OPTIONS,
// alternate model endpoints, CODEX_HOME, Git variables or runtime overrides.
export function cleanEnv() {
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
  env.PATH = process.platform === 'win32' ? join(env.SystemRoot!, 'System32') : '/usr/bin:/bin';
  return env;
}
export function discover(provider: 'codex' | 'claude') {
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
export const claude = {
  profile(schema: object) {
    return {
      env: { ...cleanEnv(), ENABLE_CLAUDEAI_MCP_SERVERS: 'false' },
      args: [
        '-p',
        '--safe-mode',
        '--strict-mcp-config',
        '--permission-prompts',
        'none',
        '--tools',
        '',
        '--output-format',
        'stream-json',
        '--verbose',
        '--json-schema',
        JSON.stringify(schema),
      ],
    };
  },
  parse(line: string) {
    const e = JSON.parse(line);
    if (e.type === 'system' && e.subtype === 'init' && e.apiKeySource !== 'none')
      throw Error('Claude authentication rejected');
    if (
      e.type === 'rate_limit_event' &&
      (e.rate_limit_info?.isUsingOverage !== false || e.rate_limit_info.overageEnabled !== false)
    )
      throw Error('Claude extra usage unsafe');
    if (e.type === 'result' && e.subtype === 'success' && !e.is_error) return e.structured_output;
  },
  preflight() {
    return { state: 'BLOCKED', reason: 'Claude billing and quota cannot be verified before inference' };
  },
};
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
  version?: string;
  at: number;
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
    !(maxUsage > 0 && maxUsage <= 80)
  )
    return { ...blocked, reason: 'unknown quota windows or plan mismatch' };
  const stats = { at, plan: r.planType, fiveHour: r.primary.usedPercent, weekly: r.secondary.usedPercent };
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
  'web_search="disabled"',
  '-c',
  'chatgpt_base_url="https://chatgpt.com/backend-api"',
  ...[
    'apps',
    'plugins',
    'hooks',
    'shell_tool',
    'unified_exec',
    'computer_use',
    'browser_use',
    'image_generation',
    'multi_agent',
    'multi_agent_v2',
    'memories',
    'view_image',
    'js_repl',
    'code_mode',
    'remote_control',
  ].flatMap((k) => ['--disable', k]),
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
  const abort = () => child.kill();
  const timeout = setTimeout(abort, 12000);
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
    await read(1, 'initialize', { clientInfo: { name: 'vmax-hub', version: '0.1.0' } });
    send({ method: 'initialized' });
    const a = await read(2, 'account/read');
    const limits = a?.account?.type === 'chatgpt' ? await read(3, 'account/rateLimits/read') : null;
    return { ...quota(a, limits, maxUsage), version: bin.version };
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
    lines.close();
    child.kill();
  }
}

export type Turn = { output: unknown; session: string; usage: Record<string, number>; promptChars: number };
export function codexArgs(schemaPath: string) {
  return [
    'exec',
    '--ignore-user-config',
    '--ephemeral',
    '--skip-git-repo-check',
    '--json',
    '-s',
    'read-only',
    ...locked,
    '-c',
    'forced_login_method="chatgpt"',
    '-c',
    'approval_policy="never"',
    '-c',
    'windows.sandbox="elevated"',
    '-c',
    'project_doc_max_bytes=0',
    '-c',
    'model_reasoning_effort="low"',
    '--output-schema',
    schemaPath,
    '-',
  ];
}
function outputSchema(role: Role) {
  // Codex supports a subset of JSON Schema. Keep all constraints in the local parser.
  const schema = z.toJSONSchema(schemas[role]);
  return JSON.stringify(schema, (k, v) =>
    ['$schema', 'minLength', 'maxLength', 'pattern', 'maxItems', 'minItems'].includes(k) ? undefined : v,
  );
}
export async function infer(
  cwd: string,
  role: Role,
  prompt: string,
  maxUsage: number,
  signal: AbortSignal,
  audit: (snapshot: Snapshot) => void,
  dispatch: () => void,
): Promise<Turn | Snapshot> {
  const bin = discover('codex');
  const schema = join(cwd, 'output.json');
  writeFileSync(schema, outputSchema(role), { flag: 'wx' });
  const check = await preflight(bin, cwd, maxUsage, signal);
  audit(check);
  if (check.state !== 'READY') return check;
  signal.throwIfAborted();
  dispatch();
  const child = spawn(bin.path, codexArgs(schema), {
    env: cleanEnv(),
    cwd,
    windowsHide: true,
    stdio: 'pipe',
  });
  const abort = () => child.kill();
  signal.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, role === 'review' ? 90000 : 180000);
  let bytes = 0,
    session = '',
    last = '',
    usage: Record<string, number> | undefined,
    failure = '',
    limited = false;
  child.stderr.resume();
  child.stdin.on('error', abort);
  child.stdout.on('data', (chunk) => {
    bytes += chunk.length;
    if (bytes > 1000000) abort();
  });
  const lines = createInterface({ input: child.stdout });
  lines.on('line', (line) => {
    try {
      const e = JSON.parse(line);
      if (e.type === 'thread.started') session = e.thread_id;
      if (e.type === 'item.completed' && e.item?.type === 'agent_message') last = e.item.text;
      if (e.type === 'turn.completed') usage = e.usage;
      if (e.type === 'turn.failed' || e.type === 'error') failure = 'turn failed';
      if (failure && /usage_limit_reached|rate_limit_exceeded|usage limit|rate limit/i.test(line)) {
        limited = true;
        abort();
      }
      if (
        ['command_execution', 'mcp_tool_call', 'web_search', 'file_change', 'collab_tool_call'].includes(
          e.item?.type,
        )
      ) {
        failure = 'unexpected tool';
        abort();
      }
    } catch {
      failure = 'invalid provider stream';
      abort();
    }
  });
  try {
    const exit = new Promise<number | null>((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });
    child.stdin.end(prompt);
    const code = await exit;
    signal.throwIfAborted();
    if (limited) {
      const pause: Snapshot = {
        state: 'WAITING_QUOTA',
        reason: 'provider limit during turn',
        at: Date.now(),
        reset: Date.now() + 300000,
      };
      audit(pause);
      return pause;
    }
    if (code !== 0 || !session || !usage || !last || failure)
      throw Error('Codex ' + (failure || 'incomplete turn') + ' exit ' + code);
    let output: unknown;
    try {
      output = JSON.parse(last);
    } catch {
      throw Error('invalid structured output');
    }
    return { output, session, usage, promptChars: prompt.length };
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
  }
}
