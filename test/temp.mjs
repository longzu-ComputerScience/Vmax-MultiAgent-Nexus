import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// Every folder of a test process lives under one parent. Open databases can keep it from being
// removed on exit, so the next test process also sweeps the parents of processes that ended.
const parent = 'vmax-tests-';
const root = join(realpathSync(tmpdir()), parent + process.pid);
const drop = (path) => {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 2 });
  } catch {
    /* swept next time */
  }
};
const ended = (pid) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return e.code === 'ESRCH';
  }
};
for (const name of readdirSync(tmpdir()))
  if (/^vmax-tests-\d+$/.test(name) && ended(Number(name.slice(parent.length)))) drop(join(tmpdir(), name));
process.on('exit', () => drop(root));
export function temp(name) {
  mkdirSync(root, { recursive: true });
  return mkdtempSync(join(root, name + '-'));
}
