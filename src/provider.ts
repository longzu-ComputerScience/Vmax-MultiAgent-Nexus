import { execFileSync, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { Agent } from './common.ts';

export const version = '0.8.0';
// The user's own environment, so agents find the same tools, Git identity and settings as in a direct
// session. Left out: variables that move the work to paid API billing or another endpoint, and those
// of the Claude or VS Code process the Hub itself may have been started from.
export function userEnv(): NodeJS.ProcessEnv {
  const drop =
    /^(?:ANTHROPIC_(?:API_KEY|AUTH_TOKEN|BASE_URL|CUSTOM_HEADERS)|CLAUDE_CODE_(?:USE_\w+|OAUTH\w*|ENTRYPOINT|SSE_PORT|SESSION\w*|CHILD\w*|EXECPATH|PLUGIN_DIRS)|CLAUDECODE|CLAUDE_AGENT_SDK\w*|CLAUDE_PID|OPENAI_(?:API_KEY|BASE_URL)|CODEX_(?:API_KEY|ACCESS_TOKEN|SANDBOX\w*|THREAD_ID)|VMAX_BRIDGE_DIR|ELECTRON_\w+|VSCODE_\w+)$/i;
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !drop.test(k)));
}
const system = (...path: string[]) => join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', ...path);
// child.kill() ends one process on Windows. Used only to stop a turn, never after a finished one:
// what an agent left running on purpose keeps running.
const stopPid = (pid: number) =>
  spawnSync(system('taskkill.exe'), ['/T', '/F', '/PID', String(pid)], { windowsHide: true, stdio: 'ignore', timeout: 8000 });
export function killTree(child: ChildProcess) {
  if (process.platform === 'win32' && child.pid && child.exitCode === null) stopPid(child.pid);
  child.kill();
}
// After a lost runner its provider process can still be working. Stop it only when pid, name and
// start time prove it is the one the Hub started. True means nothing is left running.
export function reap(child: { pid: number; at: number }) {
  const find = () => {
    const [name, at] = execFileSync(
      system('WindowsPowerShell', 'v1.0', 'powershell.exe'),
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '$p = Get-Process -Id ' + Number(child.pid) +
          ' -ErrorAction SilentlyContinue; if ($p) { $p.ProcessName + " " + ([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds() }; exit 0',
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 12000, stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim().split(' ');
    return /^(?:claude|codex|node)$/i.test(name) && Math.abs(Number(at) - child.at) < 5000;
  };
  try {
    if (!find()) return true;
    stopPid(child.pid);
    return !find();
  } catch {
    return false;
  }
}
export function codeRunning() {
  return /Code\.exe/i.test(
    execFileSync(system('tasklist.exe'), ['/FI', 'IMAGENAME eq Code.exe', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 5000 }),
  );
}
// The newest provider that VS Code installed.
const found: Partial<Record<Agent, { path: string; version: string }>> = {};
export function discover(agent: Agent) {
  const known = found[agent];
  return known && existsSync(known.path) ? known : (found[agent] = locate(agent));
}
function locate(agent: Agent) {
  const root = join(homedir(), '.vscode', 'extensions');
  const codex = agent === 'codex';
  const prefix = codex ? 'openai.chatgpt-' : 'anthropic.claude-code-';
  const bins = (existsSync(root) ? readdirSync(root) : [])
    .filter((dir) => dir.startsWith(prefix) && /^\d+\.\d+\.\d+-win32-x64$/.test(dir.slice(prefix.length)))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
    .map((dir) => join(root, dir, codex ? 'bin/windows-x86_64/codex.exe' : 'resources/native-binary/claude.exe'));
  if (!codex) bins.push(join(homedir(), '.local', 'bin', 'claude.exe'));
  for (const path of bins.filter(existsSync)) {
    const seen = execFileSync(path, ['--version'], { env: userEnv(), encoding: 'utf8', timeout: 8000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    if (/\d+\.\d+\.\d+/.test(seen)) return { path, version: seen };
  }
  throw Error(agent + ' for VS Code is not installed');
}

export type Usage = {
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  reasoning_output_tokens?: number;
  cache_write_input_tokens?: number;
};
export type Snapshot = {
  state: 'READY' | 'BLOCKED' | 'WAITING_QUOTA';
  reason: string;
  reset?: number;
  plan?: string;
  windows?: { kind: string; percent: number; reset: number }[];
  at: number;
  // The provider gave no usable answer. Says nothing about the account, so it is read again.
  unread?: boolean;
};
// Subscription only: no usage credits, no API key. A window that is used up is waited for, a percentage
// counts only when the user set one.
export function allowance(windows: NonNullable<Snapshot['windows']>, limit: number, spent: boolean, plan?: string): Snapshot {
  const at = Date.now(),
    used = windows.filter((w) => w.percent >= limit);
  return spent || used.length
    ? { state: 'WAITING_QUOTA', at, plan, windows, reason: 'subscription quota used up', reset: Math.max(at + 60000, ...used.map((w) => w.reset)) }
    : { state: 'READY', at, plan, windows, reason: 'subscription, no usage credits' };
}
// Reads the account without inference. Only an unreadable answer is tried again.
export async function gate(agent: Agent, limit = 100, signal?: AbortSignal): Promise<Snapshot> {
  for (const wait of [2000, 8000, 0])
    try {
      const seen = agent === 'codex' ? await (await import('./codex.ts')).account(limit) : await (await import('./claude.ts')).account(limit, signal);
      if (!seen.unread) return seen;
    } catch {
      if (signal?.aborted) break;
      if (wait) await delay(wait);
    }
  return { state: 'WAITING_QUOTA', unread: true, at: Date.now(), reset: Date.now() + 60000, reason: agent + ' account and quota could not be read. Nothing was sent' };
}

// An approval or question of the provider, passed on as it is and answered by ChatGPT or the user.
export type Ask = { id: string; agent: Agent; question?: boolean; what: string; detail?: unknown };
export type Answer = { allow: boolean; session?: boolean; text?: string };
export type Delivery = {
  key: string;
  nonce: string;
  attempt: string;
  agent: Agent;
  session: string;
  cwd: string;
  created: number;
  expires: number;
  // The Hub runs the turn itself, because no window holds the session.
  own?: boolean;
  child?: { pid: number; at: number };
};
export type Turn = {
  report: string;
  usage: Usage | null;
  model?: string;
  effort?: string;
  denied?: string[];
  // The session never got the message.
  unsent?: boolean;
  failure?: string;
};
export type Wait = { wait: string };
// What a provider needs for one turn, whatever way it is delivered.
export type Request = {
  home: string;
  delivery: Delivery;
  text: string;
  model?: string;
  effort?: string;
  signal: AbortSignal;
  spawned: (pid?: number) => void;
  ask: (question: Omit<Ask, 'id' | 'agent'>) => Promise<Answer>;
  progress: (stage: string, count?: number) => void;
};
