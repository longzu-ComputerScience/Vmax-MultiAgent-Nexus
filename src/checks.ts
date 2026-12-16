import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnv, discover, killTree } from './adapters.ts';
import { hash, redact, type Rights } from './policy.ts';
import { meets, type Measurement, type Verification } from './gate.ts';
import { z } from 'zod';

// npm is a script, not an .exe. Run its JavaScript entry with the same Node.
function resolveArgv([name, ...args]: string[], env: NodeJS.ProcessEnv) {
  const cli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  return name === 'npm' && existsSync(cli) ? [process.execPath, cli, ...args] : [executable(name, env), ...args];
}
function executable(name: string, env: NodeJS.ProcessEnv) {
  if (!/^[a-z0-9_-]+(?:\.exe)?$/i.test(name)) throw Error('use executable basename from project toolchain');
  for (const dir of env.PATH!.split(delimiter)) {
    const path = join(dir, process.platform === 'win32' && !name.endsWith('.exe') ? name + '.exe' : name);
    if (existsSync(path)) return realpathSync(path);
  }
  throw Error('missing tool ' + name);
}
// A repair turn is far more expensive than these lines. Keep every failure with its message
// and expected/actual values. Drop passing tests and stack frames from dependencies.
export function failures(text: string) {
  const lines = text
    .split(/\r?\n/)
    .filter(
      (l) =>
        l.trim() &&
        !/^\s*(?:✔|ok \d+|PASS\b|\.+\s*\[)|^\s+at .*(?:node:|node_modules)|duration_ms/.test(l),
    );
  const out = lines.join('\n');
  return out.length <= 4000 ? out : out.slice(0, 1200) + '\n[...]\n' + out.slice(-2700);
}
const response = z.object({ nonce: z.string(), exit: z.int(), stdout: z.string(), stderr: z.string() });
export async function sandbox(
  cwd: string,
  argv: string[],
  tools: string[],
  ms: number,
  signal: AbortSignal,
  bin = discover('codex').path,
) {
  signal.throwIfAborted();
  const env = cleanEnv(tools);
  const command = resolveArgv(argv, env);
  const nonce = randomUUID();
  const worker = fileURLToPath(new URL('./check-worker.js', import.meta.url));
  const child = spawn(
    bin,
    [
      'sandbox',
      '-c',
      'windows.sandbox="elevated"',
      '-P',
      ':workspace',
      '-C',
      cwd,
      '--',
      process.execPath,
      worker,
      nonce,
      ...command,
    ],
    {
      env,
      cwd,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    },
  );
  let output = '',
    interrupted = false;
  const stop = () => {
    interrupted = true;
    killTree(child);
  };
  const timeout = setTimeout(stop, ms);
  signal.addEventListener('abort', stop, { once: true });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (data) => {
    output += data;
    if (output.length > 120000) stop();
  });
  try {
    const code = await new Promise<number | null>((resolve) => {
      child.on('error', () => resolve(null));
      child.on('close', resolve);
    });
    if (code !== 0 || interrupted) throw Error();
    const result = response.parse(JSON.parse(output));
    if (result.nonce !== nonce) throw Error();
    return result;
  } catch {
    throw Error('sandbox failed, timed out or command could not start. No host fallback');
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', stop);
  }
}
export async function verifyNative(
  tree: string,
  r: Rights,
  candidate: string,
  scope: string,
  signal: AbortSignal,
  execute = sandbox,
): Promise<Verification> {
  const measurements: Measurement[] = [],
    details = [];
  for (const { id, argv, timeoutSeconds, metric } of r.commands) {
    const { exit, stdout, stderr } = await execute(
      tree,
      argv,
      r.tools,
      (timeoutSeconds ?? 300) * 1000,
      signal,
    );
    measurements.push({ name: id, direction: 'boolean', value: exit === 0, target: true });
    const diagnostic = redact(stdout + '\n' + stderr)
      .replaceAll(tree, '.')
      .trim();
    details.push({ id, exit, tail: exit === 0 ? diagnostic.slice(-600) : failures(diagnostic) });
    if (metric && exit === 0) {
      let value;
      try {
        value = JSON.parse(stdout.trim().split('\n').at(-1)!)[metric.key];
      } catch {}
      if (!Number.isFinite(value)) throw Error('invalid metric ' + metric.key);
      measurements.push({
        name: id + '.' + metric.key,
        direction: metric.direction,
        value,
        target: metric.target,
      });
    }
  }
  const passed = measurements.every(meets);
  const summary =
    measurements.map((m) => m.name + ' ' + m.value + ' / ' + m.target).join(', ') ||
    'no automated check, judge the evidence in the answer';
  return {
    candidate,
    id: hash({ scope, candidate, measurements, details }),
    summary,
    details,
    measurements,
    passed,
  };
}
