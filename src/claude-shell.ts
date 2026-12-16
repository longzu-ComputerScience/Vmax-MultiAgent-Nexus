// Gives headless Claude a shell on Windows inside the same OS sandbox Codex uses.
// As a PreToolUse hook it rewrites each Bash call. Bash itself is never pre-approved, so if
// this hook is missing or fails, Claude Code denies the call instead of running it directly.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cleanEnv, killTree } from './adapters.ts';

const self = fileURLToPath(import.meta.url).replaceAll('\\', '/');
const node = process.execPath.replaceAll('\\', '/');
const quote = (s: string) => {
  if (/["$`\n]/.test(s)) throw Error('unsupported path');
  return '"' + s + '"';
};
export function shellHook(codex: string, tree: string, readOnly: boolean, tools: string[]) {
  const spec = Buffer.from(JSON.stringify({ codex, tree, readOnly, tools })).toString('base64url');
  return {
    PreToolUse: [
      {
        matcher: 'Bash',
        hooks: [{ type: 'command', command: [quote(node), quote(self), 'hook', spec].join(' '), timeout: 20 }],
      },
    ],
  };
}
export function rewrite(event: any, spec: string) {
  const { command, ...rest } = event.tool_input;
  if (event.tool_name !== 'Bash' || typeof command !== 'string' || !/^[\w-]+$/.test(spec)) throw Error();
  const run = [quote(node), quote(self), 'run', spec, Buffer.from(command).toString('base64url')].join(' ');
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'allow',
      updatedInput: { ...rest, run_in_background: false, command: run },
    },
  };
}
async function main([mode, spec, encoded]: string[]) {
  const { codex, tree, readOnly, tools } = JSON.parse(Buffer.from(spec, 'base64url').toString());
  if (mode === 'hook') {
    let input = '';
    for await (const chunk of process.stdin) input += chunk;
    console.log(JSON.stringify(rewrite(JSON.parse(input), spec)));
    return;
  }
  const bash = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe');
  const child = spawn(
    codex,
    [
      'sandbox',
      '-c',
      'windows.sandbox="elevated"',
      '-P',
      readOnly ? ':read-only' : ':workspace',
      '-C',
      tree,
      '--',
      bash,
      '-c',
      Buffer.from(encoded, 'base64url').toString(),
    ],
    { cwd: tree, env: cleanEnv(tools), stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true },
  );
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => killTree(child));
  process.exitCode = await new Promise<number>((resolve) => {
    child.once('error', () => resolve(126));
    child.once('close', (code) => resolve(code ?? 1));
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main(process.argv.slice(2));
