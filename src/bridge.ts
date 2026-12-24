import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  realpathSync,
  readFileSync,
  writeFileSync,
  lstatSync,
  mkdirSync,
  renameSync,
  unlinkSync,
  readdirSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyEdits, modify, parse, type ParseError } from 'jsonc-parser';
import { z } from 'zod';
import { cleanEnv, discover } from './adapters.ts';
import { uuid } from './codex-server.ts';
import { inside, localPath, same } from './policy.ts';

// Replaced only by tests, which have no VS Code windows.
export const registry = { read: () => running() };
export const agents = () => registry.read();
function running() {
  const stdout = execFileSync(discover('claude').path, ['agents', '--json'], {
    env: cleanEnv(),
    encoding: 'utf8',
    timeout: 7000,
    windowsHide: true,
    stdio: 'pipe',
  });
  return z
    .array(
      z.object({
        sessionId: z.uuid(),
        cwd: z.string(),
        status: z.string().optional(),
        kind: z.string(),
        name: z.string().optional(),
        pid: z.int(),
      }),
    )
    .parse(JSON.parse(stdout));
}
function folder(path: string) {
  if (!existsSync(path)) mkdirSync(path, { recursive: true });
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || !stat.isDirectory() || !same(realpathSync(path), resolve(path)))
    throw Error('unsafe bridge directory');
  return path;
}
function regular(file: string) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return false;
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.nlink !== 1 ||
    stat.size > 200000 ||
    !same(realpathSync(file), file)
  )
    throw Error('unsafe bridge file');
  return true;
}
export function mailbox(home: string) {
  const root = folder(join(folder(home), 'bridge'));
  const dirs = ['live', 'claimed', 'out', 'inbox', 'cancel'] as const;
  for (const d of dirs) folder(join(root, d));
  const path = (dir: (typeof dirs)[number], id: string) => join(folder(join(root, dir)), uuid(id) + '.json');
  function read(file: string) {
    return regular(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  }
  function remove(file: string) {
    if (regular(file)) unlinkSync(file);
  }
  function put(file: string, value: unknown) {
    const tmp = file + '.' + randomUUID() + '.tmp';
    writeFileSync(tmp, JSON.stringify(value), { flag: 'wx', flush: true });
    renameSync(tmp, file);
  }
  return {
    root,
    send(task: {
      key: string;
      nonce: string;
      session: string;
      cwd: string;
      created: number;
      expires: number;
      text: string;
      [k: string]: unknown;
    }) {
      const id = uuid(task.key);
      uuid(task.nonce);
      uuid(task.session);
      localPath(task.cwd);
      if (same(root, task.cwd) || inside(task.cwd, root) || inside(root, task.cwd))
        throw Error('bridge and project overlap');
      if (
        !Number.isSafeInteger(task.expires) ||
        !Number.isSafeInteger(task.created) ||
        task.created > Date.now() ||
        task.expires <= Date.now() ||
        task.expires - task.created > 60000 ||
        !task.text.startsWith('[VMax ' + id + ']')
      )
        throw Error('stale or malformed task');
      if (Buffer.byteLength(JSON.stringify(task)) >= 200000) throw Error('task too large for mailbox');
      if (dirs.slice(1).some((d) => regular(path(d, id)))) throw Error('duplicate delivery');
      put(path('inbox', id), task);
    },
    receipt(task: { key: string; nonce: string; session: string }, cwd: string) {
      const r = read(path('out', task.key));
      if (
        r &&
        (r.key !== task.key ||
          r.nonce !== task.nonce ||
          r.session !== task.session ||
          !same(r.cwd, cwd) ||
          !Number.isFinite(r.at))
      )
        throw Error('receipt identity mismatch');
      return r;
    },
    cancel(id: string) {
      put(path('cancel', id), { at: Date.now() });
      try {
        remove(path('inbox', id));
      } catch {}
    },
    finish(id: string) {
      // Keep a short-lived tombstone for replay protection, never a prompt or transcript.
      put(path('out', id), { key: id, state: 'closed', at: Date.now() });
      for (const d of ['claimed', 'inbox', 'cancel'] as const) remove(path(d, id));
    },
    live(cwd: string | string[], now = Date.now()) {
      const result = [];
      for (const item of readdirSync(join(root, 'live'))) {
        if (!/^[0-9a-f-]{36}\.json$/.test(item)) continue;
        const id = item.slice(0, -5),
          file = path('live', id),
          v = read(file);
        if (
          !v ||
          v.session !== id ||
          ![4, 5, 6].includes(v.version) ||
          !Number.isFinite(v.at) ||
          v.at > now + 2000 ||
          now - v.at > 12000
        )
          continue;
        if ([cwd].flat().some((dir) => same(v.cwd, dir))) result.push(v);
      }
      return result;
    },
    prune() {
      for (const d of dirs)
        for (const item of readdirSync(folder(join(root, d)))) {
          if (!/^[0-9a-f-]{36}\.json$/.test(item)) continue;
          const file = path(d, item.slice(0, -5));
          if (!regular(file)) continue;
          if (d === 'inbox' && read(file)?.expires < Date.now()) {
            remove(file);
            continue;
          }
          if (Date.now() - lstatSync(file).mtimeMs > 86400000) remove(file);
        }
    },
  };
}
export function claudeRows(home: string, cwd: string | string[]) {
  const open = agents(),
    dirs = [cwd].flat();
  return mailbox(home)
    .live(dirs)
    .filter(
      (v) =>
        open.filter((a) => a.sessionId === v.session).length === 1 &&
        open.some((a) => a.sessionId === v.session && same(a.cwd, v.cwd) && a.kind === 'interactive'),
    )
    .map((v) => ({
      provider: 'claude' as const,
      session: v.session,
      name: open.find((a) => a.sessionId === v.session)?.name,
      cwd: dirs.find((dir) => same(v.cwd, dir))!,
      updated: v.at,
      model: v.model,
      approval: v.mode,
      bridge: v.version,
      status: v.status,
      turns: v.turns,
      started: v.started,
    }));
}
export function bridgePaths(home: string) {
  const plugin = realpathSync(fileURLToPath(new URL('../bridge', import.meta.url)));
  for (const rel of ['.claude-plugin/plugin.json', 'hooks/register.js', 'hooks/hooks.json'])
    if (!regular(join(plugin, rel))) throw Error('bridge installation incomplete');
  return { CLAUDE_CODE_PLUGIN_DIRS: plugin, VMAX_BRIDGE_DIR: mailbox(home).root };
}
// Preserve JSONC comments, unrelated variables and all other settings. Return no settings data.
export function configure(home: string, file: string, remove = false) {
  const paths = bridgePaths(home),
    key = 'claudeCode.environmentVariables';
  const original = regular(file) ? readFileSync(file, 'utf8') : '{}';
  if (remove && !existsSync(file)) return { paths, changed: false, enabled: false };
  let text = original;
  function entries() {
    const errors: ParseError[] = [];
    const data = parse(text, errors, { allowTrailingComma: true });
    if (
      errors.length ||
      !data ||
      typeof data !== 'object' ||
      Array.isArray(data) ||
      (key in data && !Array.isArray(data[key]))
    )
      throw Error('invalid VS Code JSONC settings');
    return data[key] ?? [];
  }
  const options = { formattingOptions: { insertSpaces: true, tabSize: 2 } };
  for (const [name, value] of Object.entries(paths)) {
    const vars = entries(),
      i = vars.findIndex((v: any) => v.name === name);
    if (vars.filter((v: any) => v.name === name).length > 1) throw Error('ambiguous environment entry');
    if (i >= 0 && vars[i].value !== value)
      throw Error('another bridge directory is configured. Resolve before switching');
    if (remove && i >= 0) text = applyEdits(text, modify(text, [key, i], undefined, options));
    if (!remove && i < 0) text = applyEdits(text, modify(text, [key, -1], { name, value }, options));
  }
  if (text !== original) {
    const tmp = file + '.' + randomUUID() + '.tmp';
    writeFileSync(tmp, text, { flag: 'wx', flush: true });
    if (regular(file) && readFileSync(file, 'utf8') !== original)
      throw Error('settings changed during update');
    renameSync(tmp, file);
  }
  text = readFileSync(file, 'utf8');
  for (const [name, value] of Object.entries(paths))
    if (entries().some((v: any) => v.name === name && v.value === value) === remove)
      throw Error('bridge settings verification failed');
  return { paths, enabled: !remove, changed: original !== text };
}
