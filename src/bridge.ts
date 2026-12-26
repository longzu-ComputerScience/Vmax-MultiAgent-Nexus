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
import { isUuid, same, uuid } from './common.ts';
import { discover, userEnv, type Delivery } from './provider.ts';

// The oldest bridge that still works. Windows with an older one must be reloaded once.
const bridgeVersion = 7;
type Open = { sessionId: string; cwd: string; status?: string; kind: string; name?: string; pid: number; startedAt?: number };

// Replaced only by tests, which have no VS Code windows.
export const registry = { read: () => running() };
export const agents = () => registry.read();
function running(): Open[] {
  const stdout = execFileSync(discover('claude').path, ['agents', '--json'], {
    env: userEnv(),
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
    stdio: 'pipe',
  });
  return JSON.parse(stdout).filter((v: Open) => isUuid(v.sessionId));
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
    stat.size > 2000000 ||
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
    if (!regular(file)) return false;
    unlinkSync(file);
    return true;
  }
  function put(file: string, value: unknown) {
    const tmp = file + '.' + randomUUID() + '.tmp';
    writeFileSync(tmp, JSON.stringify(value), { flag: 'wx', flush: true });
    renameSync(tmp, file);
  }
  return {
    root,
    send(task: Delivery & { text: string; model?: string; effort?: string }) {
      const id = uuid(task.key);
      if (task.expires <= Date.now()) throw Error('message expired before it was sent');
      if (dirs.slice(1).some((d) => regular(path(d, id)))) throw Error('duplicate delivery');
      put(path('inbox', id), task);
    },
    receipt(task: Delivery) {
      const r = read(path('out', task.key));
      if (r && r.state !== 'closed' && (r.key !== task.key || r.nonce !== task.nonce || r.session !== task.session)) throw Error('receipt identity mismatch');
      return r;
    },
    cancel(id: string) {
      put(path('cancel', id), { at: Date.now() });
      return this.withdraw(id);
    },
    // True: taken back before a window moved it, so it can never arrive any more.
    withdraw(id: string) {
      try {
        return remove(path('inbox', id));
      } catch {
        return false;
      }
    },
    // The user has something to say that cannot wait. The window stops what ran before `at`, and what
    // starts by itself after it, until the message is there.
    interrupt(session: string, at: number) {
      put(path('cancel', session), { at, expires: Date.now() + 60000 });
    },
    finish(id: string) {
      // Keep a short-lived tombstone for replay protection, never a prompt or transcript.
      put(path('out', id), { key: id, state: 'closed', at: Date.now() });
      for (const d of ['claimed', 'inbox', 'cancel'] as const) remove(path(d, id));
    },
    live(now = Date.now()) {
      return readdirSync(join(root, 'live'))
        .filter((f) => f.endsWith('.json') && isUuid(f.slice(0, -5)))
        .map((f) => read(path('live', f.slice(0, -5))))
        .filter((v) => v && isUuid(v.session) && now - v.at < 12000);
    },
    prune() {
      for (const d of dirs)
        for (const item of readdirSync(folder(join(root, d)))) {
          if (!isUuid(item.slice(0, -5))) continue;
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
// Claude sessions open in VS Code. Without a bridge entry the window has to be reloaded once.
export function windows(home: string, open = agents()) {
  const live = mailbox(home).live();
  return open
    .filter((a) => a.kind === 'interactive')
    .flatMap((a) => {
      const v = live.find((v) => v.session === a.sessionId && v.version >= bridgeVersion);
      return v ? [{ agent: 'claude' as const, session: a.sessionId, name: a.name, cwd: a.cwd, updated: v.at, model: v.model, approval: v.mode, status: v.status, stopped: !!v.stopped, turns: v.turns, started: v.started }] : [];
    });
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
