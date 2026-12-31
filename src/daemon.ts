import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createServer, connect } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mailbox } from './bridge.ts';
import { continued } from './codex.ts';
import { hash, message, randomId } from './common.ts';
import { userEnv } from './provider.ts';
import { Store, active, waiting, type Goal } from './store.ts';

const here = fileURLToPath(import.meta.url);
const runner = fileURLToPath(new URL('./runner.js', import.meta.url));
const pipe = (s: Store) =>
  process.platform === 'win32' ? '\\\\.\\pipe\\vmax-' + hash(s.home.toLowerCase()).slice(0, 20) : join(s.home, 'daemon.sock');
function detach(s: Store, entry: string, ...args: string[]) {
  const c = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', entry, ...args], {
    cwd: s.home,
    env: { ...userEnv(), VMAX_HUB_HOME: s.home },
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
const lost = (g: Goal) => !!g.owner && (g.pid ? !alive(g.pid) || Date.now() - g.heartbeat > 15000 : Date.now() - g.heartbeat > 8000);
// The window of the session can take a message now, and said so after the goal began to wait.
function free(s: Store, g: Goal, now: number) {
  if (!g.free || g.state !== 'WAITING_SESSION') return false;
  const v = mailbox(s.home).live(now).find((v) => v.session === g.sessions.claude?.id);
  return v?.status === 'idle' && !v.stopped && v.at > g.updated && !s.taken(g.id, v.session);
}
// An interrupted turn is watched for half an hour. In practice users went on after seconds, once after 18 minutes.
const patience = 30 * 60000;
const work =
  "state IN ('QUEUED','RUNNING','NEEDS_APPROVAL','WAITING_QUOTA','WAITING_SESSION','STOPPING') OR (state='BLOCKED' AND updated>? AND json_extract(data,'$.broken') IS NOT NULL)";
// The user went on with the interrupted turn in the Codex panel. Any other turn that came next ends the watch.
function goesOn(s: Store, g: Goal) {
  if (!g.broken || g.delivery || g.state === 'STOPPING' || s.taken(g.id, g.broken.delivery.session)) return false;
  const turn = continued(g.broken);
  if (turn) return s.adopt(g, turn);
  if (turn === null) {
    delete g.broken;
    s.save(g);
  }
  return false;
}
// Starts a runner for every goal that has something to do.
export function tick(s: Store, launch = (id: string, owner: string) => detach(s, runner, id, owner), now = Date.now()) {
  const jobs = s.tx(() =>
    s.db
      .prepare('SELECT data FROM goals WHERE ' + work + ' ORDER BY updated')
      .all(now - patience)
      .map((row) => JSON.parse(String(row.data)) as Goal)
      .filter((g) => (!g.owner || lost(g)) && (goesOn(s, g) || g.state !== 'BLOCKED') && !(g.due > now && !active.includes(g.state) && !free(s, g, now)))
      .map((g) => {
        // A question of a lost runner cannot be answered any more. Its turn is looked up instead.
        delete g.ask;
        Object.assign(g, { owner: randomId(), pid: null, heartbeat: Date.now() });
        if (waiting.includes(g.state)) s.save(g, { state: 'QUEUED', reason: 'trying again' });
        else if (g.state === 'NEEDS_APPROVAL') s.save(g, { state: 'RUNNING', reason: 'looking up the turn of a lost runner' });
        else s.save(g);
        return { id: g.id, owner: g.owner! };
      }),
  );
  for (const job of jobs) launch(job.id, job.owner);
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
  return pid;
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
        const end = s.meta('stop') === String(process.pid);
        if (!end) tick(s, (id, owner) => detach(s, entry, id, owner));
        const busy = s.db.prepare('SELECT 1 FROM goals WHERE ' + work + ' LIMIT 1').get(now - patience);
        idle = busy ? 0 : idle + 1;
        if (end || idle >= 240) {
          clearInterval(timer);
          s.set('stop', '');
          s.set('daemon', '');
          server.close();
        }
      } catch (e) {
        writeFileSync(join(s.home, 'daemon.err'), message(e));
      }
    }, 250);
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) serve(new Store());
