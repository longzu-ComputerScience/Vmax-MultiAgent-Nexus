import { execFileSync } from 'node:child_process';
import { z } from 'zod';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { homedir } from 'node:os';
import { shellHook } from './claude-shell.ts';
import { models } from './contracts.ts';
import {
  cleanEnv,
  discover,
  scratch,
  stream,
  usageSchema,
  type Request,
  type Snapshot,
  type Turn,
  type Usage,
} from './adapters.ts';
import { redact, type Step } from './policy.ts';

const auth = z.object({
  loggedIn: z.literal(true),
  authMethod: z.literal('claude.ai'),
  apiProvider: z.literal('firstParty'),
  subscriptionType: z.enum(['pro', 'max', 'team', 'enterprise']),
});
const init = z.object({
  type: z.literal('system'),
  subtype: z.literal('init'),
  apiKeySource: z.literal('none'),
  session_id: z.uuid(),
  model: z.enum(models.claude),
  mcp_servers: z.array(z.unknown()).length(0),
  tools: z.array(z.string()),
});
const window = z.object({
  kind: z.string().min(1),
  group: z.enum(['session', 'weekly']),
  percent: z.number().min(0).max(100),
  resets_at: z.iso.datetime({ offset: true }).nullable(),
  is_active: z.boolean(),
});
const limits = z.object({
  rate_limits: z.object({
    limits: z.array(window).min(2),
    extra_usage: z.object({ is_enabled: z.literal(false) }),
  }),
});
const result = z.object({
  type: z.literal('result'),
  subtype: z.literal('success'),
  is_error: z.literal(false),
  session_id: z.uuid(),
  duration_api_ms: z.literal(0),
  usage: z.object({
    input_tokens: z.literal(0),
    output_tokens: z.literal(0),
    cache_read_input_tokens: z.literal(0),
    cache_creation_input_tokens: z.literal(0),
  }),
});
export function decideClaude(
  login: unknown,
  start: unknown,
  report: unknown,
  end: unknown,
  error: string,
  cap: number,
): Snapshot {
  const at = Date.now();
  const blocked: Snapshot = {
    state: 'BLOCKED',
    at,
    reason: 'Claude subscription, usage credits, quota or stream unverifiable',
  };
  const a = auth.safeParse(login),
    i = init.safeParse(start),
    r = limits.safeParse(report),
    e = result.safeParse(end);
  if (login && !a.success) return { ...blocked, reason: 'Claude is not signed in with a claude.ai subscription' };
  if ((report as any)?.rate_limits?.extra_usage?.is_enabled === true)
    return { ...blocked, reason: 'Claude usage credits are on. Turn them off to stay on the subscription' };
  if (start && (start as any).apiKeySource !== 'none')
    return { ...blocked, reason: 'Claude would use an API key' };
  blocked.unread = true;
  if (
    error ||
    !a.success ||
    !i.success ||
    !r.success ||
    !e.success ||
    i.data.session_id !== e.data.session_id ||
    !(cap > 0 && cap <= 100)
  )
    return blocked;
  const rows = r.data.rate_limits.limits;
  if (
    new Set(rows.map((w) => w.kind)).size !== rows.length ||
    !rows.some((w) => w.kind === 'session' && w.group === 'session') ||
    !rows.some((w) => w.kind === 'weekly_all' && w.group === 'weekly')
  )
    return blocked;
  const windows = [];
  for (const row of rows) {
    const reset = row.resets_at === null ? 0 : Date.parse(row.resets_at);
    if (
      row.resets_at === null
        ? row.percent !== 0 || row.is_active
        : !Number.isFinite(reset) || reset <= at || reset - at > (row.group === 'session' ? 6 : 169) * 3600000
    )
      return blocked;
    windows.push({ kind: row.kind, percent: row.percent, reset });
  }
  const high = windows.filter((w) => w.percent >= cap);
  const stats = {
    at,
    plan: a.data.subscriptionType,
    windows,
    fiveHour: windows.find((w) => w.kind === 'session')!.percent,
    weekly: windows.find((w) => w.kind === 'weekly_all')!.percent,
  };
  return high.length
    ? {
        ...stats,
        state: 'WAITING_QUOTA',
        reason: 'Claude usage threshold reached',
        reset: Math.max(...high.map((w) => w.reset)),
      }
    : {
        ...stats,
        state: 'READY',
        reason: 'claude.ai subscription, credits disabled, /usage zero API time and tokens',
      };
}
// Project instructions and skills load as in a direct session. Project settings can define
// hooks, environment, credentials helpers or Bash rules, so a repository that has them runs
// without the project source. User settings would also start hooks of synced plugins.
export function sources(tree: string) {
  return ['settings.json', 'settings.local.json'].some((f) => existsSync(join(tree, '.claude', f)))
    ? ''
    : 'project';
}
// A permission rule path: ~/ for the home folder, // for an absolute path.
function rule(dir: string) {
  const rel = relative(homedir(), dir);
  if (rel && !rel.startsWith('..') && !/^[a-z]:/i.test(rel)) return '~/' + rel.replaceAll('\\', '/');
  return '//' + dir.replace(/^([a-z]):/i, (_, d: string) => d.toLowerCase()).replaceAll('\\', '/').replace(/^\/+/, '');
}
// The user's own skills, without the rest of the user settings (which can start plugin hooks or set
// another billing path). Each root is wrapped in a Hub plugin that holds nothing but a link to it.
export function skillPlugins(base = join(homedir(), '.vmax-hub', 'plugins')) {
  const dirs: string[] = [];
  for (const [name, root] of [
    ['vmax-user-skills', join(homedir(), '.claude', 'skills')],
    ['vmax-agents-skills', join(homedir(), '.agents', 'skills')],
  ]) {
    try {
      if (!existsSync(root)) continue;
      const dir = join(base, name),
        link = join(dir, 'skills'),
        manifest = join(dir, '.claude-plugin', 'plugin.json'),
        body = JSON.stringify({ name, version: '1.0.0', description: 'User skills for VMax Hub runs' });
      if (!existsSync(link)) {
        mkdirSync(dirname(manifest), { recursive: true });
        writeFileSync(manifest, body);
        symlinkSync(root, link, 'junction');
      }
      // Anything else in the plugin could add hooks, commands or servers, so it is not used.
      if (
        readdirSync(dir).sort().join() !== '.claude-plugin,skills' ||
        readdirSync(dirname(manifest)).join() !== 'plugin.json' ||
        readFileSync(manifest, 'utf8') !== body ||
        realpathSync(link) !== realpathSync(root)
      )
        continue;
      dirs.push(dir);
    } catch {
      // Without the link Claude still works, only without these skills.
    }
  }
  return dirs;
}
// Headless Claude lists the user's skills but not their CLAUDE.md, which says when to use this one.
// In 115 such sessions it was never used. Panels and Codex read the user's rule themselves.
export const workflowHint = () =>
  existsSync(join(homedir(), '.claude', 'skills', 'vmax-workflow', 'SKILL.md')) ||
  existsSync(join(homedir(), '.agents', 'skills', 'vmax-workflow', 'SKILL.md'))
    ? "For substantial work apply the vmax-workflow skill, the user's own way of working. Simple tasks do not need it."
    : '';
export function profile(step: Step, web: boolean, tree: string, tools: string[] = []) {
  if (!models.claude.includes(step.model)) throw Error('unsupported subscription model');
  const env = { ...cleanEnv(tools), ENABLE_CLAUDEAI_MCP_SERVERS: 'false' };
  const writes = step.role === 'implement';
  // The shell runs in the Codex OS sandbox. Without that binary Claude works without a shell.
  let sandbox = '';
  try {
    sandbox = discover('codex').path;
  } catch {}
  const config = [
    '--setting-sources',
    sources(tree),
    '--strict-mcp-config',
    ...skillPlugins().flatMap((dir) => ['--plugin-dir', dir]),
    '--settings',
    JSON.stringify(sandbox ? { hooks: shellHook(sandbox, tree, !writes, tools) } : {}),
  ];
  const local = ['Read', 'Glob', 'Grep', ...(writes ? ['Edit', 'Write'] : [])];
  const online = web ? ['WebSearch', 'WebFetch'] : [];
  const all = [...local, ...(sandbox ? ['Bash'] : []), 'Skill', ...online];
  const args = [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--permission-prompts',
    'none',
    ...config,
    '--model',
    step.model,
    '--effort',
    step.effort,
    '--tools',
    all.join(','),
    '--allowedTools',
    [
      ...local.map((t) => t + '(./**)'),
      ...(writes ? ['Read', 'Edit', 'Write'] : ['Read']).map((t) => t + '(' + rule(scratch(tree)) + '/**)'),
      'Read(~/.agents/skills/**)',
      'Read(~/.claude/skills/**)',
      'Skill',
      ...online,
    ].join(','),
  ];
  return { env, config, args, tools: all };
}
function checkInit(e: unknown, tools: string[]) {
  const parsed = init.parse(e);
  if (parsed.tools.some((t) => !tools.includes(t))) throw Error('unexpected Claude tool');
  return parsed.session_id;
}
export function isUiEvent(e: { type?: string; subtype?: string; error?: unknown; is_error?: boolean }) {
  return e.type === 'system' && e.subtype === 'ui_invalidate' && !e.error && !e.is_error;
}
export async function preflightClaude(
  bin: { path: string; version: string },
  tree: string,
  step: Step,
  web: boolean,
  cap: number,
  signal: AbortSignal,
  tools: string[] = [],
) {
  const p = profile(step, web, tree, tools);
  const login = auth.parse(
    JSON.parse(
      execFileSync(bin.path, [...p.config, 'auth', 'status', '--json'], {
        env: p.env,
        cwd: tree,
        windowsHide: true,
        stdio: 'pipe',
        encoding: 'utf8',
        timeout: 10000,
      }),
    ),
  );
  const args = [...p.args, '--input-format', 'stream-json', '--no-session-persistence'];
  let start: unknown, report: unknown, end: unknown;
  const input =
    JSON.stringify({
      type: 'user',
      message: { role: 'user', content: '/usage' },
      parent_tool_use_id: null,
      session_id: '',
    }) + '\n';
  const error = await stream(
    bin.path,
    args,
    p.env,
    tree,
    input,
    signal,
    30000,
    (e) => {
      if (end || e.is_error || e.error) throw Error();
      if (isUiEvent(e)) return;
      if (e.type === 'system' && e.subtype === 'init' && !start) {
        checkInit(e, p.tools);
        start = e;
      } else if (start && !report && e.type === 'assistant' && e.usage_report) report = e.usage_report;
      else if (report && e.type === 'result') end = e;
      else throw Error();
    },
    true,
  );
  return { ...decideClaude(login, start, report, end, error, cap), version: bin.version };
}
export function checkRate(info: any) {
  if (
    !['allowed', 'allowed_warning'].includes(info?.status) ||
    info.isUsingOverage !== false ||
    info.overageStatus !== 'rejected' ||
    (info.overageEnabled !== undefined && info.overageEnabled !== false)
  )
    throw Error('unknown or unsafe overage');
}
export function claudeUsage(u: any): Usage | null {
  const c = z.int().nonnegative();
  const v = z
    .object({
      input_tokens: c,
      output_tokens: c,
      cache_read_input_tokens: c,
      cache_creation_input_tokens: c,
      output_tokens_details: z.object({ thinking_tokens: c }).optional(),
    })
    .safeParse(u);
  if (!v.success) return null;
  const data = v.data;
  return (
    usageSchema.safeParse({
      input_tokens: data.input_tokens + data.cache_read_input_tokens + data.cache_creation_input_tokens,
      cached_input_tokens: data.cache_read_input_tokens,
      cache_write_input_tokens: data.cache_creation_input_tokens,
      output_tokens: data.output_tokens,
      reasoning_output_tokens: data.output_tokens_details?.thinking_tokens,
    }).data ?? null
  );
}
export async function inferenceClaude(bin: string, r: Request): Promise<Turn> {
  const p = profile(r.step, r.web, r.tree, r.tools);
  const args = [...p.args];
  if (r.parent) args.push('--resume', r.parent.id);
  if (r.step.role === 'review') args.push('--no-session-persistence');
  let session: string | undefined,
    report = '',
    ended = false,
    rate = false;
  const items: Record<string, number> = Object.create(null);
  const result: Turn = { usage: null, total: null, report, items };
  const previews = scratch(r.tree);
  mkdirSync(previews, { recursive: true });
  const error = await stream(bin, args, p.env, r.tree, r.prompt, r.signal, r.deadline - Date.now(), (e) => {
    if (ended || e.type === 'error' || (e.error && e.type !== 'result')) throw Error();
    if (e.type === 'system' && e.subtype === 'init') {
      if (session) throw Error();
      session = checkInit(e, p.tools);
      if (r.parent && r.parent.id !== session) throw Error();
    } else if (e.type === 'rate_limit_event') {
      checkRate(e.rate_limit_info);
      rate = true;
    } else if (e.type === 'assistant') {
      if (!session || e.error) throw Error();
      for (const block of e.message.content)
        if (block.type === 'tool_use') {
          if (!p.tools.includes(block.name)) throw Error();
          items[block.name] = (items[block.name] ?? 0) + 1;
        }
    } else if (e.type === 'result') {
      result.usage = claudeUsage(e.usage);
      if (!result.usage?.output_tokens && !result.usage?.input_tokens) result.usage = null;
      if (
        !session ||
        e.session_id !== session ||
        e.error ||
        e.subtype !== 'success' ||
        e.is_error !== false ||
        e.usage?.fallback_credit != null
      )
        throw Error();
      report = redact(z.string().parse(e.result));
      ended = true;
    }
  }, false, r.spawned).finally(() => rmSync(previews, { recursive: true, force: true }));
  // Claude print results are per invocation. Maintain a separate session sum.
  if (result.usage) {
    const total = { ...result.usage };
    if (r.parent)
      for (const k of Object.keys(total) as (keyof Usage)[]) {
        const prev = r.parent.usage[k];
        if (prev === undefined) delete total[k];
        else total[k] = prev + total[k]!;
      }
    result.total = total;
  }
  const failure =
    error ||
    (!ended || !rate || !report || !result.usage
      ? 'incomplete Claude turn or missing rate event'
      : undefined);
  return { ...result, report, session, failure };
}
