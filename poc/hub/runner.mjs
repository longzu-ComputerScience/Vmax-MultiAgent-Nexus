// Runner wrapper: one process per agent attempt, detached from the daemon.
// Writes every agent stdout line to an append-only JSONL log, plus heartbeat and a final exit record.
// If the daemon dies, the runner and agent keep going; a restarted daemon re-reads the log (no duplicate run).
// Usage: node runner.mjs <log-path> <spec-json-path>
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const [logPath, specPath] = process.argv.slice(2);
const spec = JSON.parse(readFileSync(specPath, 'utf8')); // { cmd, args, cwd, env, stdin }
const write = (rec) => appendFileSync(logPath, JSON.stringify({ ts: Date.now(), ...rec }) + '\n');
const hbPath = logPath + '.hb';

write({ kind: 'runner_start', pid: process.pid });
const child = spawn(spec.cmd, spec.args, { cwd: spec.cwd, env: spec.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
child.stdin.end(spec.stdin ?? '');
write({ kind: 'agent_spawned', pid: child.pid });
createInterface({ input: child.stdout }).on('line', (line) => write({ kind: 'stdout', line }));
let errTail = '';
child.stderr.on('data', (d) => { errTail = (errTail + d).slice(-2000); });
const hb = setInterval(() => writeFileSync(hbPath, String(Date.now())), 2000);
writeFileSync(hbPath, String(Date.now()));
child.on('close', (code, signal) => {
  clearInterval(hb);
  write({ kind: 'exit', code, signal, stderrTail: errTail });
  process.exit(0);
});
