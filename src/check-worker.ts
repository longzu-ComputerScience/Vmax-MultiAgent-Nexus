// This module only runs as the child of codex sandbox. It separates a
// completed failing test from a sandbox launch/timeout failure.
import { spawnSync } from 'node:child_process';
const [nonce, exe, ...args] = process.argv.slice(2);
const result = spawnSync(exe, args, {
  windowsHide: true,
  encoding: 'utf8',
  maxBuffer: 4 * 1024 * 1024,
  stdio: ['ignore', 'pipe', 'pipe'],
});
if (result.error || result.status === null) process.exit(125);
console.log(
  JSON.stringify({
    nonce,
    exit: result.status,
    stdout: result.stdout.slice(-16000),
    stderr: result.stderr.slice(-8000),
  }),
);
