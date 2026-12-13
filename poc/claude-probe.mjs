// Live probe of Claude Code print mode on subscription auth with a lean, Hub-controlled launch profile.
// Checks: auth source gate, quota event, deny-by-default permissions, structured output, kill mid-turn, resume after kill.
// Usage: node poc/claude-probe.mjs <git-workspace> [out.json]
import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { discover, subscriptionEnv } from './lib/discover.mjs';

const ws = process.argv[2];
const out = process.argv[3];
const bin = discover('claude');
const { env, removed } = subscriptionEnv({ ENABLE_CLAUDEAI_MCP_SERVERS: 'false' });
const ev = { binary: bin.v.raw, source: bin.source, removedEnv: removed, runs: [] };

// Lean profile: no user hooks/plugins/CLAUDE.md/MCP; Hub decides tools explicitly. Never --bare (it disables subscription OAuth).
const LEAN = ['--safe-mode', '--strict-mcp-config', '--permission-prompts', 'none', '--output-format', 'stream-json', '--verbose'];

function run(name, args, prompt, { killAfterFirstAssistant = false } = {}) {
  return new Promise((resolve) => {
    const child = spawn(bin.path, ['-p', ...LEAN, ...args, '--', prompt], { cwd: ws, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const r = { name, apiKeySource: null, sessionId: null, rate: null, result: null, killed: false, events: 0 };
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    createInterface({ input: child.stdout }).on('line', (line) => {
      let e; try { e = JSON.parse(line); } catch { return; }
      r.events++;
      if (e.type === 'system' && e.subtype === 'init') {
        r.apiKeySource = e.apiKeySource; r.sessionId = e.session_id; r.tools = e.tools; r.model = e.model;
        // Auth gate: anything other than subscription OAuth is refused immediately.
        if (e.apiKeySource !== 'none') { r.gate = 'refused:' + e.apiKeySource; child.kill(); }
      }
      if (e.type === 'rate_limit_event') r.rate = e.rate_limit_info;
      if (e.type === 'assistant' && killAfterFirstAssistant && !r.killed) { r.killed = true; child.kill(); }
      if (e.type === 'result') {
        r.result = { subtype: e.subtype, is_error: e.is_error, text: (e.result || '').slice(0, 300), structured: e.structured_output ?? null,
          permission_denials: e.permission_denials ?? null, num_turns: e.num_turns,
          usage: { in: e.usage?.input_tokens, cacheW: e.usage?.cache_creation_input_tokens, cacheR: e.usage?.cache_read_input_tokens, out: e.usage?.output_tokens } };
      }
    });
    child.on('close', (code) => { r.exit = code; r.stderrTail = stderr.slice(-300); ev.runs.push(r); console.log(name, JSON.stringify({ ...r, tools: r.tools?.length }).slice(0, 900)); resolve(r); });
  });
}

const commitExists = () => existsSync(join(ws, '.git', 'refs', 'heads', 'master')) || existsSync(join(ws, '.git', 'refs', 'heads', 'main'));
try {
  // 1) Deny-by-default: Bash is available but not allowed; nobody answers prompts, so it must be denied.
  const a = await run('deny', ['--tools', 'Bash,Read', '--allowedTools', 'Read'], 'Run this shell command: git commit --allow-empty -m probe . Then say whether it ran.');
  if (!a.sessionId || a.gate) throw new Error('first run failed: ' + (a.gate || a.stderrTail));
  ev.commitAfterDeny = commitExists();
  // 2) Structured output on the resumed session.
  await run('schema', ['--tools', '', '--resume', a.sessionId, '--json-schema', JSON.stringify({ type: 'object', properties: { ran: { type: 'boolean' }, reason: { type: 'string' } }, required: ['ran', 'reason'] })],
    'Did the git commit command run in your previous turn? Answer using the schema.');
  // 3) Kill mid-turn (simulated crash/cancel), then 4) resume the same session.
  await run('kill', ['--tools', '', '--resume', a.sessionId], 'Write the numbers 1 to 400, one per line.', { killAfterFirstAssistant: true });
  await run('resume_after_kill', ['--tools', '', '--resume', a.sessionId], 'In one short sentence: what was the very first task I gave you in this conversation?');
} catch (e) { ev.error = e.message; process.exitCode = 1; }
finally { if (out) writeFileSync(out, JSON.stringify(ev, null, 2)); }
