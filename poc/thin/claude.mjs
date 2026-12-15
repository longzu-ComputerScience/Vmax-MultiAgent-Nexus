// Claude Code on a subscription only: a billing gate that runs before any model call, then guarded print-mode runs.
// The gate sends the documented /usage command, which Claude Code answers locally (zero tokens, zero API time).
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { cleanEnv, discover } from '../../src/adapters.ts';

const base = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-prompts', 'none'];
export const profiles = {
  // What opening Claude Code by hand loads: user and project settings, plugins, skills, account connectors.
  user: { flags: [], env: {} },
  // Proposed: keep CLAUDE.md, skills and project settings, drop every MCP server the Hub did not pass explicitly.
  thin: { flags: ['--strict-mcp-config'], env: { ENABLE_CLAUDEAI_MCP_SERVERS: 'false' } },
  // Same, and skip user settings (that is where plugins are switched on).
  thin_project: { flags: ['--strict-mcp-config', '--setting-sources', 'project,local'], env: { ENABLE_CLAUDEAI_MCP_SERVERS: 'false' } },
  // MVP profile: no customization at all.
  safe: { flags: ['--safe-mode', '--strict-mcp-config'], env: { ENABLE_CLAUDEAI_MCP_SERVERS: 'false' } },
};
function launch(cwd, profile, extra) {
  const bin = discover('claude'), p = profiles[profile];
  return { version: bin.version, child: spawn(bin.path, [...base, ...p.flags, ...extra], { cwd, env: { ...cleanEnv(), ...p.env }, stdio: 'pipe', windowsHide: true }) };
}

/** Pure decision, so it can be unit tested. Anything missing or unexpected blocks. */
export function decide(init, report, maxUsage) {
  const block = (reason) => ({ state: 'BLOCKED', reason });
  if (init?.apiKeySource !== 'none') return block('not using the claude.ai subscription login');
  const limits = report?.rate_limits?.limits, credits = report?.rate_limits?.extra_usage;
  if (!Array.isArray(limits) || !limits.length) return block('plan limits unavailable');
  if (credits?.is_enabled !== false) return block('usage credits are on or their state is unknown');
  if (!limits.every((l) => Number.isFinite(l.percent)) || !['session', 'weekly'].every((g) => limits.some((l) => l.group === g))) return block('unknown plan windows');
  const high = limits.filter((l) => l.percent >= maxUsage);
  const usage = Object.fromEntries(limits.map((l) => [l.kind, l.percent]));
  return high.length ? { state: 'WAITING_QUOTA', reason: 'usage threshold reached', usage, reset: high.map((l) => l.resets_at).sort().at(-1) } : { state: 'READY', reason: 'subscription login, usage credits off', usage };
}
/** Uses the same profile as the run, because settings can also supply an API key. */
export async function gate(cwd, profile, maxUsage = 70) {
  const t0 = Date.now();
  const { child } = launch(cwd, profile, ['--input-format', 'stream-json', '--no-session-persistence', '--tools', '']);
  let init, report, result;
  const timer = setTimeout(() => child.kill(), 30000);
  child.stderr.resume();
  createInterface({ input: child.stdout }).on('line', (line) => {
    let e; try { e = JSON.parse(line); } catch { return; }
    if (e.type === 'system' && e.subtype === 'init') init = e;
    if (e.usage_report) report = e.usage_report;
    if (e.type === 'result') { result = e; child.stdin.end(); }
  });
  const done = new Promise((res) => child.on('close', res));
  child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: '/usage' }, parent_tool_use_id: null, session_id: '' }) + '\n');
  await done; clearTimeout(timer);
  const spent = (result?.usage?.input_tokens ?? 0) + (result?.usage?.output_tokens ?? 0);
  return { ...decide(init, report, maxUsage), ms: Date.now() - t0, tokens: spent, apiMs: result?.duration_api_ms };
}
export async function claude({ cwd, profile, prompt, tools, allowed, model = 'claude-sonnet-5-5', effort = 'medium', mode, resume, persist = false, timeout = 600000 }) {
  const g = await gate(cwd, profile);
  if (g.state !== 'READY') throw Error('gate ' + g.state + ': ' + g.reason);
  const extra = ['--model', model, '--effort', effort];
  if (tools !== undefined) extra.push('--tools', tools);
  if (allowed) extra.push('--allowedTools', allowed);
  if (mode) extra.push('--permission-mode', mode);
  if (resume) extra.push('--resume', resume);
  if (!persist) extra.push('--no-session-persistence');
  const t0 = Date.now();
  const { child, version } = launch(cwd, profile, extra);
  const r = { profile, version, gate: g, rate: [], toolUse: {}, refused: null };
  const timer = setTimeout(() => child.kill(), timeout);
  child.stderr.on('data', (d) => { r.stderr = ((r.stderr ?? '') + d).slice(-400); });
  createInterface({ input: child.stdout }).on('line', (line) => {
    let e; try { e = JSON.parse(line); } catch { return; }
    if (e.type === 'system' && e.subtype === 'init') {
      Object.assign(r, { session: e.session_id, model: e.model, tools: e.tools.length, mcp: e.mcp_servers?.length, skills: e.skills?.length, plugins: e.plugins?.length, agents: e.agents?.length });
      if (e.apiKeySource !== 'none') { r.refused = 'auth source changed'; child.kill(); }
    }
    if (e.type === 'rate_limit_event') {
      const i = e.rate_limit_info; r.rate.push({ status: i.status, isUsingOverage: i.isUsingOverage, overageEnabled: i.overageEnabled, overageStatus: i.overageStatus, overageDisabledReason: i.overageDisabledReason });
      if (i.isUsingOverage === true) { r.refused = 'usage credits in use'; child.kill(); }
    }
    if (e.type === 'assistant') for (const b of e.message.content) if (b.type === 'tool_use') r.toolUse[b.name] = (r.toolUse[b.name] ?? 0) + 1;
    if (e.type === 'result') { const u = e.usage; Object.assign(r, { subtype: e.subtype, text: e.result, turns: e.num_turns, denials: e.permission_denials?.map((d) => d.tool_name), usage: { input: u.input_tokens, cacheWrite: u.cache_creation_input_tokens, cacheRead: u.cache_read_input_tokens, output: u.output_tokens } }); }
  });
  const done = new Promise((res) => child.on('close', res));
  child.stdin.end(prompt);
  r.exit = await done; clearTimeout(timer); r.ms = Date.now() - t0;
  return r;
}
