// Runs a list of benchmark jobs one after another and waits for quota by itself.
// node bench/queue.mjs "h1-orders claude 1" "h1-orders hub 1" ...
import { spawnSync, execFileSync } from 'node:child_process';
import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { quota } from './run.mjs';

const work = process.env.BENCH_WORK ?? join(homedir(), 'Documents', 'vmax04', 'bench');
const log = (s) => { console.log(s); appendFileSync(join(work, 'queue.log'), new Date().toLocaleTimeString('vi-VN') + ' ' + s + '\n'); };
// Leave room for a whole run and keep most of the week for the user.
const start = Number(process.env.BENCH_START ?? 62), week = Number(process.env.BENCH_WEEK ?? 45);
const needs = { claude: ['claude'], 'hub-claude': ['claude'], 'hub-review': ['claude'], 'old-claude': ['claude'], codex: ['codex'], 'hub-codex': ['codex'] };
for (const job of process.argv.slice(2)) {
  const [task, arm, rep = '1'] = job.split(' ');
  if (existsSync(join(work, [task, arm, rep].join('.'), 'result.json'))) { log('skip ' + job); continue; }
  let ready = false, fails = 0;
  while (!ready) {
    ready = true;
    for (const p of needs[arm] ?? ['claude', 'codex']) {
      const q = await quota(p);
      if (q.weekly >= week) { log('stop, weekly ' + p + ' ' + q.weekly + '%'); process.exit(3); }
      if (q.state === 'BLOCKED' && ++fails > 5) { log('stop, ' + p + ' blocked: ' + q.reason); process.exit(4); }
      if (q.state === 'READY' && q.fiveHour < start) continue;
      ready = false;
      const reset = q.windows?.find((w) => w.kind === 'session')?.reset ?? Date.now() + 60000;
      log('wait ' + p + ' ' + q.fiveHour + '% until ' + new Date(reset).toLocaleTimeString('vi-VN'));
      await delay(Math.min(Math.max(60000, reset - Date.now() + 30000), 1200000));
      break;
    }
  }
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(import.meta.dirname, 'run.mjs'), task, arm, rep], { encoding: 'utf8', maxBuffer: 1 << 26, windowsHide: true });
  log(r.status ? 'ERROR ' + job + ' ' + r.stderr.slice(-900) : r.stdout.trim());
}
