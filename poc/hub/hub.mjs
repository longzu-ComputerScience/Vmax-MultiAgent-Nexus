#!/usr/bin/env node
// VMax Hub PoC: CLI + daemon in one file. Every CLI command prints one JSON object (for ChatGPT via Desktop Commander).
// Commands:
//   ensure                         start the daemon if not running (detached), return immediately
//   submit --agent A --cwd D --prompt P [--key K] [--sandbox S] [--tools T]
//   status [RUN_ID]                one run (with recent events) or a list
//   events RUN_ID [--since N]      events after seq N
//   wait RUN_ID [--timeout SEC]    block until terminal state or timeout (no model calls)
//   cancel RUN_ID
//   stop                           stop the daemon (runs keep going and are re-adopted on next start)
//   daemon                         internal: run the daemon loop
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { connect, createServer } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, now } from './db.mjs';
import { discover, subscriptionEnv } from '../lib/discover.mjs';

process.removeAllListeners('warning'); // silence node:sqlite ExperimentalWarning in JSON output
const HERE = dirname(fileURLToPath(import.meta.url));
const HOME = resolve(process.env.VMAX_HUB_HOME || join(homedir(), '.vmax-hub-poc'));
const PIPE = '\\\\.\\pipe\\vmax-hub-' + createHash('sha256').update(HOME.toLowerCase()).digest('hex').slice(0, 12);
const TERMINAL = new Set(['SUCCEEDED', 'FAILED', 'CANCELLED']);
const MAX_PARALLEL = 2;
const HEARTBEAT_STALE_MS = 10000;
mkdirSync(HOME, { recursive: true });
const db = openDb(join(HOME, 'hub.db'));
const out = (o) => { process.stdout.write(JSON.stringify(o) + '\n'); };

function args(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) o[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
    else o._.push(argv[i]);
  }
  return o;
}

// ---------- adapters: turn a run into a process spec; parse provider events ----------
const CLAUDE_LEAN = ['--safe-mode', '--strict-mcp-config', '--permission-prompts', 'none', '--output-format', 'stream-json', '--verbose'];
function buildSpec(run, opts) {
  const resume = run.attempt > 1 && run.session_id;
  const prompt = resume ? 'You were interrupted. Continue the original task from where you stopped and give the final answer.' : run.prompt;
  if (run.agent === 'fake') {
    const [steps, ms, mode] = (run.prompt.match(/^fake:(\d+):(\d+):?(\w*)/) || []).slice(1);
    return { cmd: process.execPath, args: [join(HERE, 'fake-agent.mjs'), steps || '5', ms || '500', mode || ''], cwd: run.cwd, env: process.env };
  }
  if (run.agent === 'codex') {
    const bin = discover('codex'); const { env } = subscriptionEnv();
    const base = ['--json', '--skip-git-repo-check'];
    const a = resume ? ['exec', 'resume', ...base, run.session_id, '-'] : ['exec', ...base, '-s', opts.sandbox || 'read-only', '-C', run.cwd, '-'];
    return { cmd: bin.path, args: a, cwd: run.cwd, env, stdin: prompt };
  }
  if (run.agent === 'claude') {
    const bin = discover('claude'); const { env } = subscriptionEnv({ ENABLE_CLAUDEAI_MCP_SERVERS: 'false' });
    const a = ['-p', ...CLAUDE_LEAN, '--tools', opts.tools ?? '', ...(resume ? ['--resume', run.session_id] : []), '--', prompt];
    return { cmd: bin.path, args: a, cwd: run.cwd, env };
  }
  throw new Error('unknown agent ' + run.agent);
}

// Normalized view of one provider stdout line.
function parseLine(agent, line) {
  let e; try { e = JSON.parse(line); } catch { return { type: 'raw' }; }
  if (e.type === 'thread.started') return { type: 'session', sessionId: e.thread_id };
  if (e.type === 'system' && e.subtype === 'init') return { type: 'session', sessionId: e.session_id, authOk: e.apiKeySource === 'none', authSource: e.apiKeySource };
  if (e.type === 'item.completed' && e.item?.type === 'agent_message') return { type: 'message', text: e.item.text };
  if (e.type === 'item.completed' && e.item?.type === 'error') return { type: 'warning', text: e.item.message };
  if (e.type === 'turn.completed') return { type: 'turn_done', ok: true, usage: e.usage };
  if (e.type === 'turn.failed') return { type: 'turn_done', ok: false, text: e.error?.message };
  if (e.type === 'rate_limit_event') return { type: 'quota', info: e.rate_limit_info };
  if (e.type === 'assistant') return { type: 'progress' };
  if (e.type === 'result') return { type: 'turn_done', ok: e.subtype === 'success' && !e.is_error, text: e.result, usage: e.usage };
  return { type: 'other' };
}

// ---------- daemon ----------
function alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }
function killTree(pid) { try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); } catch {} }
function readLog(path) { return existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; }

function startAttempt(run) {
  const attempt = run.attempt + 1;
  const dir = join(HOME, 'runs', run.id); mkdirSync(dir, { recursive: true });
  const logPath = join(dir, `attempt-${attempt}.jsonl`);
  const spec = buildSpec({ ...run, attempt }, JSON.parse(run.opts || '{}'));
  const specPath = join(dir, `attempt-${attempt}.spec.json`);
  writeFileSync(specPath, JSON.stringify(spec)); // contains env; lives in the private Hub home, never in the repo
  const r = spawn(process.execPath, [join(HERE, 'runner.mjs'), logPath, specPath], { detached: true, stdio: 'ignore', windowsHide: true });
  r.unref();
  db.prepare(`UPDATE runs SET state='RUNNING', attempt=?, runner_pid=?, log_path=?, updated_at=? WHERE id=? AND state='QUEUED'`)
    .run(attempt, r.pid, logPath, now(), run.id);
}

function reconcile(run) {
  const recs = readLog(run.log_path);
  const ins = db.prepare('INSERT OR IGNORE INTO events (run_id, attempt, seq, ts, type, data) VALUES (?,?,?,?,?,?)');
  let session = run.session_id, lastText = null, done = null, exit = null, authBad = null;
  recs.forEach((rec, i) => {
    if (rec.kind === 'stdout') {
      const p = parseLine(run.agent, rec.line);
      if (p.type === 'session') { session = p.sessionId; if (p.authOk === false) authBad = p.authSource; }
      if (p.type === 'message') lastText = p.text;
      if (p.type === 'turn_done') { done = p; if (p.text) lastText = p.text; }
      if (!['raw', 'other', 'progress'].includes(p.type)) ins.run(run.id, run.attempt, i, rec.ts, p.type, JSON.stringify(p));
    } else {
      ins.run(run.id, run.attempt, i, rec.ts, rec.kind, JSON.stringify(rec));
      if (rec.kind === 'exit') exit = rec;
    }
  });
  if (session !== run.session_id) db.prepare('UPDATE runs SET session_id=? WHERE id=?').run(session, run.id);
  if (authBad) { killTree(run.runner_pid); return finish(run, 'FAILED', null, `auth gate: provider reported ${authBad}; refusing non-subscription billing`); }
  if (run.cancel_requested) { killTree(run.runner_pid); return finish(run, 'CANCELLED', lastText, null); }
  if (exit) {
    if (exit.code === 0 && done?.ok) return finish(run, 'SUCCEEDED', lastText, null);
    return retryOrFail(run, `agent exit ${exit.code}: ${(exit.stderrTail || done?.text || '').slice(-300)}`);
  }
  // No exit record: is the runner still alive? Heartbeat guards against PID reuse.
  // A just-started runner has no heartbeat yet: measure staleness from the attempt start (updated_at) until it does.
  const hb = existsSync(run.log_path + '.hb') ? Number(readFileSync(run.log_path + '.hb', 'utf8')) : run.updated_at;
  if (!alive(run.runner_pid) || now() - hb > HEARTBEAT_STALE_MS) {
    killTree(run.runner_pid);
    return retryOrFail(run, 'runner lost (crash or reboot)');
  }
}
function finish(run, state, result, error) {
  db.prepare('UPDATE runs SET state=?, result=?, error=?, updated_at=? WHERE id=?').run(state, result, error, now(), run.id);
}
function retryOrFail(run, why) {
  if (run.attempt < run.max_attempts) db.prepare(`UPDATE runs SET state='QUEUED', error=?, updated_at=? WHERE id=?`).run(why, now(), run.id);
  else finish(run, 'FAILED', null, why);
}

function tick() {
  for (const run of db.prepare(`SELECT * FROM runs WHERE state='RUNNING'`).all()) reconcile(run);
  db.prepare(`UPDATE runs SET state='CANCELLED', updated_at=? WHERE state='QUEUED' AND cancel_requested=1`).run(now());
  const running = db.prepare(`SELECT cwd FROM runs WHERE state='RUNNING'`).all();
  const busy = new Set(running.map((r) => r.cwd.toLowerCase()));
  let slots = MAX_PARALLEL - running.length;
  for (const run of db.prepare(`SELECT * FROM runs WHERE state='QUEUED' ORDER BY created_at`).all()) {
    if (slots <= 0) break;
    if (busy.has(run.cwd.toLowerCase())) continue; // one writer per working tree
    startAttempt(run); busy.add(run.cwd.toLowerCase()); slots--;
  }
}

function daemon() {
  const srv = createServer((s) => { s.end(JSON.stringify({ pid: process.pid, home: HOME }) + '\n'); });
  srv.on('error', (e) => { if (e.code === 'EADDRINUSE') { out({ ok: false, error: 'daemon already running' }); process.exit(0); } throw e; });
  srv.listen(PIPE, () => {
    writeFileSync(join(HOME, 'daemon.pid'), String(process.pid));
    const loop = () => { try { tick(); } catch (e) { writeFileSync(join(HOME, 'daemon.err'), String(e.stack)); } };
    loop(); setInterval(loop, 500);
  });
}

// ---------- client ----------
function ping() {
  return new Promise((res) => {
    const s = connect(PIPE); let buf = '';
    s.on('data', (d) => { buf += d; }); s.on('end', () => res(JSON.parse(buf))); s.on('error', () => res(null));
  });
}
async function ensure() {
  const p = await ping(); if (p) return { running: true, started: false, pid: p.pid };
  const d = spawn(process.execPath, [fileURLToPath(import.meta.url), 'daemon'], { detached: true, stdio: 'ignore', windowsHide: true, env: process.env });
  d.unref();
  for (let i = 0; i < 50; i++) { await new Promise((r) => setTimeout(r, 100)); const q = await ping(); if (q) return { running: true, started: true, pid: q.pid }; }
  return { running: false, started: false };
}
const view = (r) => r && ({ id: r.id, agent: r.agent, state: r.state, attempt: r.attempt, session_id: r.session_id, cancel_requested: !!r.cancel_requested, result: r.result, error: r.error, updated_at: r.updated_at });

const a = args(process.argv.slice(2));
const cmd = a._[0];
if (cmd === 'daemon') daemon();
else if (cmd === 'ensure') out(await ensure());
else if (cmd === 'stop') { const p = await ping(); if (p) process.kill(p.pid); out({ stopped: !!p }); }
else if (cmd === 'submit') {
  if (!a.agent || !a.cwd || !a.prompt) { out({ ok: false, error: 'submit needs --agent --cwd --prompt' }); process.exit(2); }
  const existing = a.key && db.prepare('SELECT * FROM runs WHERE idem_key=?').get(a.key);
  if (existing) out({ ok: true, duplicate: true, run: view(existing) });
  else {
    const id = randomUUID();
    const opts = JSON.stringify({ sandbox: a.sandbox, tools: a.tools });
    db.prepare(`INSERT INTO runs (id, idem_key, agent, cwd, prompt, opts, state, created_at, updated_at) VALUES (?,?,?,?,?,?,'QUEUED',?,?)`)
      .run(id, a.key || null, a.agent, resolve(a.cwd), a.prompt, opts, now(), now());
    const d = await ensure();
    out({ ok: true, duplicate: false, run: view(db.prepare('SELECT * FROM runs WHERE id=?').get(id)), daemon: d });
  }
} else if (cmd === 'status') {
  if (a._[1]) {
    const r = db.prepare('SELECT * FROM runs WHERE id=?').get(a._[1]);
    const ev = db.prepare('SELECT attempt, seq, type, data FROM events WHERE run_id=? ORDER BY attempt DESC, seq DESC LIMIT 5').all(a._[1]);
    out({ run: view(r), recent_events: ev.reverse(), daemon: await ping() });
  } else out({ runs: db.prepare('SELECT * FROM runs ORDER BY created_at DESC LIMIT 20').all().map(view), daemon: await ping() });
} else if (cmd === 'events') {
  const since = Number(a.since ?? -1);
  out({ events: db.prepare('SELECT attempt, seq, ts, type, data FROM events WHERE run_id=? AND (attempt*1000000+seq) > ? ORDER BY attempt, seq').all(a._[1], since) });
} else if (cmd === 'wait') {
  const until = now() + Number(a.timeout ?? 60) * 1000; let r;
  while ((r = db.prepare('SELECT * FROM runs WHERE id=?').get(a._[1])) && !TERMINAL.has(r.state) && now() < until) await new Promise((x) => setTimeout(x, 500));
  out({ run: view(r), timed_out: !TERMINAL.has(r?.state) });
} else if (cmd === 'cancel') {
  const c = db.prepare(`UPDATE runs SET cancel_requested=1, updated_at=? WHERE id=? AND state IN ('QUEUED','RUNNING')`).run(now(), a._[1]).changes;
  out({ ok: c === 1 });
} else { out({ ok: false, error: 'unknown command', usage: 'ensure|submit|status|events|wait|cancel|stop' }); process.exit(2); }
