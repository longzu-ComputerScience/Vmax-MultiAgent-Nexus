import { createHash, randomUUID } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, normalize, relative } from 'node:path';

export type Agent = 'codex' | 'claude';
export const agentName = { codex: 'Codex', claude: 'Claude' };
// session: a native session ID, new (opened in VS Code) or background (no window).
// Model and effort are the user's own unless the request names them.
export type Choice = { session?: string; model?: string; effort?: string };
// Only what the user asked for. Nexus has no limits of its own.
export type Budget = { turns?: number; minutes?: number };
export type Brief = {
  text: string;
  context?: string;
  to: Agent | 'claude+codex';
  codex: Choice;
  claude: Choice;
  budget: Budget;
};
// Where a session works: in its VS Code tab, or without a window.
export type Surface = 'panel' | 'background';
// background: Nexus made it without a window. surface: the choice of the user, see Store.surface.
export type Session = { id: string; cwd: string; background?: boolean; surface?: Surface };
export type Project = { id: string; repo: string; workspace?: string };
// Where the user works: agents start there. Sessions may also be open in the repository itself.
export const home = (p: Project) => p.workspace ?? p.repo;

export const randomId = () => randomUUID().replaceAll('-', '').slice(0, 16);
export const hash = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
export const isUuid = (v: unknown): v is string =>
  typeof v === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
export function uuid(v: unknown) {
  if (!isUuid(v)) throw Error('session ID expected');
  return v;
}
// Windows paths differ in letter case, slashes and the long path prefix without being different.
const plain = (path: string) => normalize(path.replace(/^\\\\\?\\/, '')).replace(/[\\/]+$/, '').toLowerCase();
export const same = (a: string, b: string) => plain(a) === plain(b);
export function inside(root: string, path: string) {
  const rel = relative(root, path);
  return !!rel && !isAbsolute(rel) && !rel.startsWith('..');
}
export function folder(path: string) {
  if (!isAbsolute(path)) throw Error('absolute path expected');
  const real = realpathSync.native(path);
  if (!statSync(real).isDirectory()) throw Error('not a folder: ' + path);
  return real;
}
// Known credential formats only. They are kept out of the Nexus database, code is left as it is.
const credential =
  /\bsk-[A-Za-z0-9_-]{20,}|\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}|\bAKIA[0-9A-Z]{16}\b|\bAIza[0-9A-Za-z_-]{35}|\bxox[abprs]-[0-9A-Za-z-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----)?/g;
export const redact = (text: string) => text.replace(credential, '[redacted credential]');
export function message(e: unknown) {
  return redact(e instanceof Error ? e.message : 'operation failed').slice(0, 600);
}
