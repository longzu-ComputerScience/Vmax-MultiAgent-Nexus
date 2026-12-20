import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork, spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { fixture, direct } from './fixture.mjs';
import { ping, tick } from '../dist/daemon.js';
import { reap } from '../dist/adapters.js';

const worker = fileURLToPath(new URL('./process.mjs', import.meta.url));
const cli = fileURLToPath(new URL('../bin/vmax.mjs', import.meta.url));
async function until(fn) {
  const end = Date.now() + 24000;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await delay(100);
  }
  throw Error('process condition timed out');
}
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
test('Windows process lifecycle with isolated simulated provider', async (t) => {
  const { home, s, submit, root } = fixture();
  const children = [];
  const launch = () => {
    const child = fork(worker, [], {
      env: { ...process.env, VMAX_HUB_HOME: home },
      silent: true,
      windowsHide: true,
    });
    children.push(child);
    return child;
  };
  const command = (...args) =>
    JSON.parse(execFileSync(process.execPath, [cli, ...args, '--home', home], { encoding: 'utf8' }));
  const runs = (id) => s.db.prepare('SELECT * FROM runs WHERE goal=?').all(id);
  const started = (id) => until(() => s.goal(id).effect === 'inference' && s.goal(id).pid);
  t.after(() => {
    for (const c of children) if (c.exitCode === null && !c.signalCode) c.kill();
  });
  let daemon = launch();
  await until(async () => (await ping(s)) === daemon.pid);
  await t.test('one named pipe owner, competing daemon exits', async () => {
    const other = launch();
    await until(() => other.exitCode !== null);
    assert.equal(await ping(s), daemon.pid);
    assert.equal(other.exitCode, 0);
  });
  await t.test(
    'short lived CLI returns, same key after disconnection stays single, daemon crash adopts runner',
    async () => {
      const args = [
        'goal',
        'create',
        '--project',
        'scratch',
        '--key',
        'duplicate',
        '--brief-file',
        root + '/direct.json',
      ];
      // A short-lived command must not wait for the goal. Compare with a command that does no work,
      // measured now, because starting Node alone can take over a second while the suite runs.
      const timed = (fn) => {
        const t = Date.now();
        const value = fn();
        return [value, Date.now() - t];
      };
      const [, idle] = timed(() => command('--help'));
      const [g, create] = timed(() => command(...args));
      assert.ok(create < idle + 2000, create + ' ms against ' + idle + ' ms');
      const pid = await started(g.id);
      daemon.kill();
      await until(async () => !(await ping(s)));
      assert.ok(alive(pid));
      daemon = launch();
      await until(async () => (await ping(s)) === daemon.pid);
      const b = command(...args);
      assert.equal(b.duplicate, true);
      assert.equal(b.id, g.id);
      await until(() => s.goal(g.id).state === 'COMPLETED');
      assert.equal(runs(g.id).length, 1);
      const [view, status] = timed(() => command('status', g.id));
      assert.equal(view.state, 'COMPLETED');
      assert.ok(status < idle + 1000, status + ' ms against ' + idle + ' ms');
    },
  );
  await t.test('runner crash after dispatch is blocked without replay', async () => {
    const id = submit();
    process.kill(await started(id));
    await until(() => s.goal(id).state === 'BLOCKED');
    assert.match(s.goal(id).reason, /uncertain inference/);
    assert.equal(runs(id).length, 1);
    assert.equal(runs(id)[0].state, 'LOST');
  });
  await t.test('cancel in flight interrupts provider and clears runner lease', async () => {
    const id = submit();
    const pid = await started(id);
    assert.equal(command('goal', 'cancel', id).state, 'CANCELLED');
    await until(() => !alive(pid) && !s.goal(id).owner);
    assert.equal(runs(id)[0].state, 'INTERRUPTED');
    assert.equal(s.goal(id).p.commit, undefined);
  });
  await t.test('one lease per goal, parallel trees and bounded slots', async () => {
    const a = submit(),
      b = submit(),
      c = submit();
    const [p1, p2] = await Promise.all([started(a), started(b)]);
    assert.notEqual(p1, p2);
    assert.equal(s.goal(c).owner, null);
    for (const id of [a, b, c]) s.control(id, 'cancel');
    await until(() => !alive(p1) && !alive(p2));
  });
  await t.test('pause, discard interrupted turn and resume with a new preflight', async () => {
    const id = submit();
    const pid = await started(id);
    s.control(id, 'pause');
    await until(() => !alive(pid) && !s.goal(id).owner);
    s.control(id, 'resume');
    await until(() => s.goal(id).state === 'COMPLETED');
    assert.deepEqual(
      runs(id).map((r) => r.state),
      ['INTERRUPTED', 'RETURNED'],
    );
    assert.equal(
      s.db.prepare("SELECT COUNT(*) AS n FROM events WHERE goal=? AND kind='preflight'").get(id).n,
      2,
    );
  });
});
test('before-dispatch loss retries once, second failure stops; uncertain publication never retried', () => {
  const { s, submit } = fixture();
  const id = submit(direct);
  let attempts = 0;
  const launch = () => {
    attempts++;
  };
  tick(s, launch);
  for (let i = 0; i < 2; i++) {
    const g = s.goal(id);
    g.heartbeat = 1;
    s.save(g);
    tick(s, launch);
  }
  assert.equal(s.goal(id).state, 'FAILED', s.goal(id).reason);
  assert.equal(attempts, 2);
  const g = s.goal(submit());
  g.owner = 'lost';
  g.effect = 'publish';
  g.heartbeat = 1;
  s.save(g);
  tick(s, launch);
  assert.equal(s.goal(g.id).state, 'BLOCKED');
  assert.throws(() => s.control(g.id, 'resume'), /inspect branch/);
  assert.equal(attempts, 2);
});
test('a lost runner leaves no provider process and its goal continues once from the files', async () => {
  const { s, submit } = fixture();
  const g = s.goal(submit(direct));
  const orphan = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  const at = Date.now();
  const lose = () => {
    const live = s.goal(g.id);
    Object.assign(live, { owner: 'lost', pid: null, effect: 'inference', heartbeat: 1, state: 'EXECUTING' });
    live.p.stage = 'turn';
    s.save(live);
  };
  lose();
  s.set('child-' + g.id, JSON.stringify({ pid: orphan.pid, at }));
  let owners = 0;
  tick(s, () => owners++);
  await until(() => !alive(orphan.pid));
  assert.equal(s.goal(g.id).state, 'EXECUTING');
  assert.equal(s.goal(g.id).p.resumed, true);
  assert.match(s.goal(g.id).p.feedback, /interrupted/);
  assert.equal(owners, 1);
  lose();
  s.set('child-' + g.id, JSON.stringify({ pid: 4, at }));
  tick(s, () => owners++);
  assert.equal(s.goal(g.id).state, 'BLOCKED');
  assert.equal(owners, 1);
});
test('a reused process id is never stopped', { skip: process.platform !== 'win32' }, () => {
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  try {
    assert.equal(reap({ pid: other.pid, at: Date.now() - 60000 }), true);
    assert.ok(alive(other.pid));
  } finally {
    other.kill();
  }
});
