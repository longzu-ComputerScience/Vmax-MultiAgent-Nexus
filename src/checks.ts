import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnv, discover } from './adapters.ts';
import { hash, redact, type Rights } from './policy.ts';
import { meets, type Measurement, type Verification } from './gate.ts';
import { z } from 'zod';

function executable(name: string, env: NodeJS.ProcessEnv) {
  if (!/^[a-z0-9_-]+(?:\.exe)?$/i.test(name)) throw Error('use executable basename from project toolchain');
  for (const dir of env.PATH!.split(delimiter)) {
    const path = join(dir, process.platform === 'win32' && !name.endsWith('.exe') ? name + '.exe' : name);
    if (existsSync(path)) return realpathSync(path);
  }
  throw Error('missing tool ' + name);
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
  const exe = executable(argv[0], env);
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
      exe,
      ...argv.slice(1),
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
    child.kill();
  };
  const timeout = setTimeout(stop, ms);
  signal.addEventListener('abort', stop, { once: true });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (data) => {
    output += data;
    if (output.length > 60000) stop();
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
    // Keep failing test names and the error, omit traceback source lines.
    const diagnostic = redact(stdout + '\n' + stderr)
      .replaceAll(tree, '.')
      .trim();
    const tail =
      exit === 0
        ? diagnostic
        : diagnostic
            .split(/\r?\n/)
            .filter((line) => line && !/^\s+|^[>^]|^E\s+[^A-Z]/.test(line))
            .slice(-5)
            .join('\n');
    details.push({ id, exit, tail: tail.slice(-1200) });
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
  if (!measurements.length) throw Error('no acceptance checks');
  const passed = measurements.every(meets);
  const summary = measurements.map((m) => m.name + ' ' + m.value + ' / ' + m.target).join(', ');
  return {
    candidate,
    id: hash({ scope, candidate, measurements, details }),
    summary,
    details,
    measurements,
    passed,
  };
}
