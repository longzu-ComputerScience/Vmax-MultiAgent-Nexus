import { spawn } from 'node:child_process';
import { createServer, connect } from 'node:net';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Store, active, interrupted, randomId, type Goal } from './store.ts';
import { hash } from './policy.ts';
import { next } from './workflow.ts';
import { cleanEnv, reap } from './adapters.ts';
import { message } from './runner.ts';

const here = fileURLToPath(import.meta.url);
const runner = fileURLToPath(new URL('./runner.js', import.meta.url));
const pipe = (s: Store) =>
  process.platform === 'win32'
    ? '\\\\.\\pipe\\vmax-' + hash(s.home.toLowerCase()).slice(0, 20)
    : join(s.home, 'daemon.sock');
function detach(s: Store, entry: string, ...args: string[]) {
  const c = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', entry, ...args], {
    cwd: s.home,
    env: { ...cleanEnv(), VMAX_HUB_HOME: s.home },
    stdio: 'ignore',
    windowsHide: true,
    detached: true,
  });
  c.on('error', (e) => writeFileSync(join(s.home, 'daemon.err'), message(e)));
  c.unref();
}
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
function expire(s: Store, g: Goal) {
  const out = { state: 'EXHAUSTED', reason: 'wall budget exhausted' };
  if (!g.p.delivery) return s.save(g, out);
  g.p.after = out;
  g.due = 0;
  s.save(g, { state: 'STOPPING', reason: 'wall budget exhausted, stopping the native turn' });
}
function recover(s: Store, g: Goal) {
  if (
    !g.owner ||
    (g.pid ? alive(g.pid) && Date.now() - g.heartbeat < 15000 : Date.now() - g.heartbeat < 8000)
  )
    return;
  if (g.state === 'STOPPING') {
    g.owner = null;
    g.pid = null;
    s.save(g);
    return;
  }
  if (g.p.delivery && active.includes(g.state) && g.effect === 'inference') {
    g.owner = null;
    g.pid = null;
    if (Date.now() >= g.deadline) expire(s, g);
    else s.save(g, { ...next(g.p), reason: 'reconcile existing delivery' });
    return;
  }
  s.db.prepare("UPDATE runs SET state='LOST',ended=? WHERE goal=? AND state='RUNNING'").run(Date.now(), g.id);
  g.owner = null;
  g.pid = null;
  const effect = g.effect;
  g.effect = null;
  if (!active.includes(g.state)) {
    s.save(g);
    return;
  }
  // With its process gone, a headless turn can continue from the files it left. Once only.
  const child = JSON.parse(s.meta('child-' + g.id) || 'null');
  if (effect === 'inference' && child && g.recoveries < 1 && reap(child)) {
    s.set('child-' + g.id, '');
    g.recoveries++;
    g.p.resumed = true;
    g.p.feedback ||= interrupted;
    s.save(g, { ...next(g.p), reason: 'runner lost, continuing from the files on disk' });
    return;
  }
  if (effect) {
    s.save(g, {
      state: 'BLOCKED',
      reason:
        'uncertain ' +
        (effect === 'publish' ? 'commit, inspect branch and amend' : effect + ', inspect before resume'),
    });
    return;
  }
  g.recoveries++;
  s.save(
    g,
    g.recoveries > 1
      ? { state: 'FAILED', reason: 'repeated runner loss' }
      : { state: 'QUEUED', reason: 'retry before dispatch' },
  );
}
function wake(s: Store, g: Goal, now: number) {
  if (!g.idle && now >= g.deadline) return expire(s, g);
  if (g.state === 'WAITING_EXTERNAL' && now >= g.watchUntil)
    return s.save(g, { state: 'BLOCKED', reason: 'job timed out' });
  if (now < g.due) return;
  if (g.state === 'WAITING_QUOTA' || g.state === 'WAITING_SESSION') {
    g.due = 0;
    s.save(g, next(g.p));
  } else if (g.state === 'WAITING_EXTERNAL') {
    const row = s.db.prepare('SELECT state,note FROM jobs WHERE goal=? AND rev=?').get(g.id, g.rev);
    if (row?.state === 'COMPLETE') {
      g.p.jobResult = String(row.note);
      g.due = 0;
      s.save(g, next(g.p));
    } else if (row?.state === 'RUNNING') {
      g.due = now + g.interval;
      g.interval = Math.min(g.interval * 2, 60000);
      s.save(g);
    } else s.save(g, { state: 'BLOCKED', reason: 'external job failed or missing' });
  }
}
export function tick(
  s: Store,
  launch = (id: string, owner: string) => detach(s, runner, id, owner),
  now = Date.now(),
) {
  const claims = s.tx(() => {
    const rows = s.db
      .prepare(
        `SELECT data FROM goals WHERE state NOT IN ('COMPLETED','CANCELLED','FAILED','PAUSED','BLOCKED','STAGNATED','EXHAUSTED','AWAITING_APPROVAL')
      OR json_extract(data,'$.owner') IS NOT NULL ORDER BY updated`,
      )
      .all();
    const goals = rows.map((row) => JSON.parse(String(row.data)) as Goal);
    for (const g of goals) {
      recover(s, g);
      if (!g.owner && (active.includes(g.state) || g.state.startsWith('WAITING_'))) wake(s, g, now);
    }
    const jobs = [];
    let slots = 2 - goals.filter((g) => g.owner).length;
    for (const g of goals) {
      if (!slots) break;
      if (g.owner || !(active.includes(g.state) || (g.state === 'STOPPING' && now >= g.due))) continue;
      g.owner = randomId();
      g.heartbeat = Date.now();
      s.save(g);
      jobs.push({ id: g.id, owner: g.owner });
      slots--;
    }
    return jobs;
  });
  for (const job of claims) launch(job.id, job.owner);
}
export async function ping(s: Store) {
  return new Promise<number | null>((resolve) => {
    const socket = connect(pipe(s));
    socket.setTimeout(300);
    socket.once('data', (buf) => {
      socket.destroy();
      resolve(Number(String(buf)) || null);
    });
    socket.once('timeout', () => socket.destroy());
    socket.once('error', () => resolve(null));
    socket.once('close', () => resolve(null));
  });
}
export async function ensure(s: Store) {
  let pid = await ping(s);
  if (!pid) {
    detach(s, here);
    for (let i = 0; i < 12 && !pid; i++) {
      await delay(60);
      pid = await ping(s);
    }
  }
  return { running: !!pid, pid };
}
export function serve(s: Store, entry = runner) {
  const server = createServer((socket) => {
    socket.on('error', () => socket.destroy());
    socket.end(String(process.pid));
  });
  server.on('error', (e: NodeJS.ErrnoException) => {
    if (e.code !== 'EADDRINUSE') throw e;
  });
  server.listen(pipe(s), () => {
    s.set('daemon', String(process.pid));
    let idle = 0,
      last = Date.now(),
      hold = 0;
    const timer = setInterval(() => {
      try {
        // After sleep every heartbeat looks stale. Let live runners report before judging them.
        const now = Date.now();
        if (now - last > 5000) hold = now + 15000;
        last = now;
        if (now < hold) return;
        if (s.meta('stop') === String(process.pid)) {
          clearInterval(timer);
          s.set('stop', '');
          server.close();
          return;
        }
        tick(s, (id, owner) => detach(s, entry, id, owner));
        idle = s.db
          .prepare(
            `SELECT 1 FROM goals WHERE state IN ('QUEUED','WAITING_QUOTA','WAITING_EXTERNAL','WAITING_SESSION','STOPPING')
           OR json_extract(data,'$.owner') IS NOT NULL LIMIT 1`,
          )
          .get()
          ? 0
          : idle + 1;
        if (idle >= 240) {
          clearInterval(timer);
          server.close();
        }
      } catch (e) {
        writeFileSync(join(s.home, 'daemon.err'), message(e));
      }
    }, 250);
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) serve(new Store());
