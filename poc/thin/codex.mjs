// Guarded Codex calls for the thin-orchestration pilots. Every call passes the production quota/billing gate first.
// Profiles differ only in launch configuration. Model, effort and service tier are pinned so arms stay comparable.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { createInterface } from 'node:readline';
import { cleanEnv, discover, preflight } from '../../src/adapters.ts';

export const MODEL = 'gpt-6.2-sol';
// Published credit rates for gpt-6.2-sol (input 50, cached 2.5, output 250 per 1M). Expressed as uncached-input equivalents.
export const weighted = (u) => Math.round(u.input_tokens - u.cached_input_tokens + 0.05 * u.cached_input_tokens + 5 * u.output_tokens);

const c = (kv) => ['-c', kv];
const pinned = (effort) => ['-m', MODEL, ...c(`model_reasoning_effort="${effort}"`), ...c('service_tier="default"'), ...c('forced_login_method="chatgpt"'), ...c('approval_policy="never"')];
const off = (...names) => names.flatMap((n) => ['--disable', n]);
// Desktop-app extras a headless coding run cannot use. Shell, patching, project docs, skills and search stay on.
const headless = off('apps', 'plugins', 'computer_use', 'browser_use', 'image_generation', 'multi_agent', 'remote_control');

export const profiles = {
  // Freeze the 0.1 control arm here. Production no longer exports a tool-less MVP profile.
  mvp: () => ['--ignore-user-config', '--ephemeral', '--json', '-s', 'read-only',
    ...c('model_provider="openai"'), ...c('web_search="disabled"'), ...c('chatgpt_base_url="https://chatgpt.com/backend-api"'),
    ...off('apps', 'plugins', 'hooks', 'shell_tool', 'unified_exec', 'computer_use', 'browser_use', 'image_generation',
      'multi_agent', 'multi_agent_v2', 'memories', 'view_image', 'js_repl', 'code_mode', 'remote_control'),
    ...c('windows.sandbox="elevated"'), ...c('project_doc_max_bytes=0'), ...pinned('low')],
  // Proposed: native tools inside the sandbox, user config ignored, unrelated desktop features off.
  native: ({ effort = 'low', sandbox = 'workspace-write' } = {}) => ['--ignore-user-config', '--json', '-s', sandbox, ...pinned(effort), ...c('windows.sandbox="elevated"'), ...headless],
  // Outcome of overhead.mjs: drop connectors and hooks, keep every switch that sits in the shared prompt prefix.
  thin: ({ effort = 'low', sandbox = 'workspace-write' } = {}) => ['--ignore-user-config', '--json', '-s', sandbox, ...pinned(effort), ...c('windows.sandbox="elevated"'), ...off('apps', 'plugins', 'remote_control', 'hooks')],
  // Same without trimming, to price the trimming itself.
  untrimmed: ({ effort = 'low', sandbox = 'workspace-write' } = {}) => ['--ignore-user-config', '--json', '-s', sandbox, ...pinned(effort), ...c('windows.sandbox="elevated"')],
  // Default tool set, only the named features off. Used to find which switch breaks the shared prompt cache.
  ablate: ({ effort = 'low', without = [], config = [] } = {}) => ['--ignore-user-config', '--json', '-s', 'workspace-write', ...pinned(effort), ...c('windows.sandbox="elevated"'), ...off(...without), ...config.flatMap(c)],
  // What a person gets by opening Codex by hand: their own config, plugins and MCP servers.
  user: ({ effort = 'low', sandbox = 'workspace-write' } = {}) => ['--json', '-s', sandbox, ...pinned(effort)],
};

// The MVP environment has only System32 on PATH, so no project toolchain is reachable. Add fixed, known tool directories.
const tools = [
  join(process.env.ProgramFiles, 'Git', 'cmd'),
  join(process.env.ProgramFiles, 'nodejs'),
  join(process.env.LOCALAPPDATA, 'Programs', 'Python', 'Python312'),
].filter(existsSync);
export const toolEnv = () => {
  const env = cleanEnv();
  return { ...env, PATH: [...tools, env.PATH, join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0')].join(delimiter) };
};

export function rollout(session) {
  if (!/^[0-9a-f-]{36}$/.test(session)) return null;
  const root = join(homedir(), '.codex', 'sessions');
  const file = readdirSync(root, { recursive: true }).find((f) => String(f).endsWith(session + '.jsonl'));
  if (!file) return null;
  const rows = readFileSync(join(root, String(file)), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { file: join(root, String(file)), rows };
}
export const requests = (session) =>
  (rollout(session)?.rows ?? []).filter((r) => r.type === 'event_msg' && r.payload?.type === 'token_count' && r.payload.info)
    .map((r) => r.payload.info.last_token_usage);

export async function codex({ cwd, profile, prompt, resume, schema, effort, sandbox, without, config, ephemeral = false, maxUsage = 80, timeout = 600000 }) {
  const bin = discover('codex');
  const gate = await preflight(bin, cwd, maxUsage);
  if (gate.state !== 'READY') throw Error('gate ' + gate.state + ': ' + gate.reason);
  const args = ['exec', ...profiles[profile]({ effort, sandbox, without, config }), '--skip-git-repo-check'];
  if (ephemeral && !args.includes('--ephemeral')) args.push('--ephemeral');
  if (schema) args.push('--output-schema', schema);
  args.push('-C', cwd);
  if (resume) args.push('resume', resume);
  args.push('-');
  const t0 = Date.now();
  const child = spawn(bin.path, args, { cwd, env: profile === 'mvp' ? cleanEnv() : toolEnv(), windowsHide: true, stdio: 'pipe' });
  const timer = setTimeout(() => child.kill(), timeout);
  const r = { profile, resumed: !!resume, promptChars: prompt.length, gate: { fiveHour: gate.fiveHour, weekly: gate.weekly }, session: '', text: '', usage: null, commands: [], items: {}, errors: [] };
  let stderr = '';
  child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-1500); });
  createInterface({ input: child.stdout }).on('line', (line) => {
    let e; try { e = JSON.parse(line); } catch { return; }
    if (e.type === 'thread.started') r.session = e.thread_id;
    if (e.type === 'turn.completed') r.usage = e.usage;
    if (e.type === 'turn.failed' || e.type === 'error') r.errors.push(JSON.stringify(e).slice(0, 400));
    if (e.type === 'item.completed') {
      r.items[e.item.type] = (r.items[e.item.type] ?? 0) + 1;
      if (e.item.type === 'agent_message') r.text = e.item.text;
      if (e.item.type === 'command_execution') r.commands.push({ cmd: e.item.command.slice(0, 220), exit: e.item.exit_code });
    }
  });
  const done = new Promise((res, rej) => { child.on('error', rej); child.on('close', res); });
  child.stdin.end(prompt);
  r.exit = await done; clearTimeout(timer);
  r.ms = Date.now() - t0;
  if (r.usage && resume) {
    // `turn.completed` reports the running total of the whole session, so a resumed turn has to be priced from its own requests.
    r.sessionUsage = r.usage;
    const rows = rollout(r.session)?.rows ?? [];
    const last = rows.findLastIndex((x) => x.payload?.type === 'task_started');
    const own = rows.slice(last).filter((x) => x.payload?.type === 'token_count' && x.payload.info).map((x) => x.payload.info.last_token_usage);
    r.usage = Object.fromEntries(Object.keys(r.usage).map((k) => [k, own.reduce((n, u) => n + (u[k] ?? 0), 0)]));
  }
  if (!r.usage) r.stderr = stderr;
  else r.weighted = weighted(r.usage);
  return r;
}
