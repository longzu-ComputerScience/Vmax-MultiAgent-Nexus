// Durability tests for the Hub PoC with the fake agent (no inference, no quota).
// Usage: node poc/hub/test-recovery.mjs   (uses an isolated temporary Hub home)
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const HUB = join(dirname(fileURLToPath(import.meta.url)), 'hub.mjs');
const home = mkdtempSync(join(tmpdir(), 'vmax-hub-test-'));
const env = { ...process.env, VMAX_HUB_HOME: home };
const hub = (...a) => JSON.parse(execFileSync(process.execPath, [HUB, ...a], { env, encoding: 'utf8' }).trim().split('\n').pop());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const killF = (pid) => { try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); } catch {} };
const daemonPid = () => Number(readFileSync(join(home, 'daemon.pid'), 'utf8'));
const cwdA = mkdtempSync(join(tmpdir(), 'vmax-cwdA-'));
const cwdB = mkdtempSync(join(tmpdir(), 'vmax-cwdB-'));
const results = [];
async function test(name, fn) {
  const t0 = Date.now();
  try { await fn(); results.push({ name, ok: true, ms: Date.now() - t0 }); console.log('PASS', name); }
  catch (e) { results.push({ name, ok: false, error: e.message }); console.log('FAIL', name, e.message); }
}

await test('happy path: submit returns immediately, run succeeds, events stored', async () => {
  const t0 = Date.now();
  const s = hub('submit', '--agent', 'fake', '--cwd', cwdA, '--prompt', 'fake:4:300');
  assert.ok(Date.now() - t0 < 5000, 'submit should not block on the agent');
  const w = hub('wait', s.run.id, '--timeout', '20');
  assert.equal(w.run.state, 'SUCCEEDED'); assert.equal(w.run.attempt, 1); assert.equal(w.run.result, 'step 4');
  const ev = hub('events', s.run.id).events;
  assert.ok(ev.filter((e) => e.type === 'message').length === 4, 'four message events');
});

await test('idempotency: same key twice creates one run', async () => {
  const a = hub('submit', '--agent', 'fake', '--cwd', cwdA, '--prompt', 'fake:2:100', '--key', 'k-1');
  const b = hub('submit', '--agent', 'fake', '--cwd', cwdA, '--prompt', 'fake:2:100', '--key', 'k-1');
  assert.equal(b.duplicate, true); assert.equal(a.run.id, b.run.id);
  assert.equal(hub('wait', a.run.id, '--timeout', '20').run.state, 'SUCCEEDED');
});

await test('daemon crash mid-run: agent keeps running, restarted daemon adopts it, no duplicate attempt', async () => {
  const s = hub('submit', '--agent', 'fake', '--cwd', cwdA, '--prompt', 'fake:12:300');
  await sleep(1500);
  const before = hub('status', s.run.id).run; assert.equal(before.state, 'RUNNING');
  process.kill(daemonPid()); await sleep(1500); // kill only the daemon process, like a real crash (a tree kill would also take its runners)
  assert.equal(hub('status').daemon, null, 'daemon is down');
  hub('ensure');
  const w = hub('wait', s.run.id, '--timeout', '30');
  assert.equal(w.run.state, 'SUCCEEDED'); assert.equal(w.run.attempt, 1, 'adopted, not re-run');
  const msgs = hub('events', s.run.id).events.filter((e) => e.type === 'message');
  assert.equal(msgs.length, 12, 'every step recorded exactly once');
});

await test('runner crash: detected via pid/heartbeat, retried as attempt 2', async () => {
  const s = hub('submit', '--agent', 'fake', '--cwd', cwdA, '--prompt', 'fake:10:300');
  await sleep(1200);
  const { DatabaseSync } = await import('node:sqlite');
  const pid = new DatabaseSync(join(home, 'hub.db')).prepare('SELECT runner_pid FROM runs WHERE id=?').get(s.run.id).runner_pid;
  killF(pid);
  const w = hub('wait', s.run.id, '--timeout', '30');
  assert.equal(w.run.state, 'SUCCEEDED'); assert.equal(w.run.attempt, 2);
});

await test('cancel: running run stops, agent process tree killed', async () => {
  const s = hub('submit', '--agent', 'fake', '--cwd', cwdA, '--prompt', 'fake:100:200');
  await sleep(1200);
  const { DatabaseSync } = await import('node:sqlite');
  const pid = new DatabaseSync(join(home, 'hub.db')).prepare('SELECT runner_pid FROM runs WHERE id=?').get(s.run.id).runner_pid;
  assert.equal(hub('cancel', s.run.id).ok, true);
  const w = hub('wait', s.run.id, '--timeout', '10');
  assert.equal(w.run.state, 'CANCELLED'); await sleep(500); assert.equal(alive(pid), false);
});

await test('one writer per working tree; different trees run in parallel', async () => {
  const a1 = hub('submit', '--agent', 'fake', '--cwd', cwdA, '--prompt', 'fake:16:300');
  const a2 = hub('submit', '--agent', 'fake', '--cwd', cwdA, '--prompt', 'fake:2:100');
  const b1 = hub('submit', '--agent', 'fake', '--cwd', cwdB, '--prompt', 'fake:4:300');
  for (const r of [a1, a2, b1]) assert.equal(hub('wait', r.run.id, '--timeout', '30').run.state, 'SUCCEEDED');
  // Measure actual overlap. A fixed-time status sample can miss a short run.
  const lifetime = ({ run }) => {
    const events = hub('events', run.id).events;
    return { start: events.find(e => e.type === 'runner_start').ts, end: events.find(e => e.type === 'exit').ts };
  };
  const [first, second, parallel] = [a1, a2, b1].map(lifetime);
  assert.ok(second.start >= first.end, 'same-tree writers overlapped');
  assert.ok(parallel.start < first.end && first.start < parallel.end, 'different trees did not overlap');
});

await test('persistent failure: bounded retries then FAILED with reason', async () => {
  const s = hub('submit', '--agent', 'fake', '--cwd', cwdB, '--prompt', 'fake:1:100:fail');
  const w = hub('wait', s.run.id, '--timeout', '20');
  assert.equal(w.run.state, 'FAILED'); assert.equal(w.run.attempt, 2); assert.match(w.run.error, /exit 3/);
});

hub('stop');
const passed = results.filter((r) => r.ok).length;
console.log(JSON.stringify({ home, passed, total: results.length, results }, null, 1));
process.exitCode = passed === results.length ? 0 : 1;
