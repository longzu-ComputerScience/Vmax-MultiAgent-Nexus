import { spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { agents, windows } from './bridge.ts';
import { closed, folderOf } from './claude.ts';
import { createThread, rows as threads, server } from './codex.ts';
import { home, isUuid, same, type Agent, type Choice, type Project, type Session } from './common.ts';
import { codeRunning, userEnv } from './provider.ts';
import { related, type Store } from './store.ts';

// VS Code of the user. Tests name another profile folder in the environment.
async function openCode(cwd: string, uri: string) {
  const bin = join(process.env.LOCALAPPDATA!, 'Programs', 'Microsoft VS Code', 'Code.exe');
  if (!existsSync(bin)) throw Error('VS Code not found');
  const profile = process.env.VMAX_CODE_PROFILE;
  const env = profile ? ['--user-data-dir', realpathSync(join(profile, 'code')), '--extensions-dir', realpathSync(join(profile, 'extensions'))] : [];
  for (const args of [[cwd], ['--open-url', uri]]) {
    // Hiding also hides the first window of a cold start.
    const child = spawn(bin, [...env, ...args], { cwd, windowsHide: false, env: userEnv(), stdio: 'ignore', detached: true });
    await new Promise<void>((ok, bad) => {
      child.once('spawn', ok);
      child.once('error', bad);
    });
    child.unref();
    await delay(1100);
  }
}
export async function show(s: Store, agent: Agent, session: Session) {
  // A panel opened now would not see the end of that turn, and the history would go two ways.
  const ready = () => {
    try {
      return agent === 'codex' || windows(s.home).some((v) => v.session === session.id);
    } catch {
      // The list can time out while VS Code is starting.
      return false;
    }
  };
  if (s.taken('', session.id) && !ready()) throw Error('a turn runs in this session without a window. Open it when that has ended');
  await openCode(session.cwd, agent === 'codex' ? 'vscode://openai.chatgpt/local/' + session.id : 'vscode://anthropic.claude-code/open?session=' + session.id);
  for (const end = Date.now() + 60000; !ready(); await delay(1500))
    if (Date.now() > end) throw Error('the Claude session did not open in VS Code yet. If VS Code asks there whether the Claude Code extension may open a link, only the user can allow it. While the session is closed, messages go on in the background');
}

// Native sessions of a project: what is open, and what its history holds.
export function list(s: Store, project: Project, agent?: Agent) {
  const mine = related(project),
    rows: Record<string, unknown>[] = [],
    missing: string[] = [];
  const add = (name: Agent, read: () => Record<string, unknown>[]) => {
    if (agent && agent !== name) return;
    try {
      rows.push(...read());
    } catch {
      missing.push(name);
    }
  };
  add('claude', () => {
    const all = agents(),
      ready = windows(s.home, all);
    const open = all
      .filter((a) => a.kind === 'interactive' && mine(a.cwd))
      .map((a) => ({ open: true, ...(ready.find((v) => v.session === a.sessionId) ?? { agent: 'claude', session: a.sessionId, name: a.name, cwd: a.cwd, status: a.status, reload: 'this VS Code window needs one reload before it can take messages' }) }));
    const old = [project.repo, ...(project.workspace ? [project.workspace] : [])].flatMap((dir) => closed(dir)).filter((v) => !all.some((a) => a.sessionId === v.session));
    return [...open, ...old];
  });
  add('codex', () => threads(mine).slice(0, 12));
  // Made by Nexus without a window. A session of the user that went on in the background stays theirs.
  const own = s.db.prepare("SELECT 1 FROM goals,json_each(data,'$.sessions') v WHERE json_extract(v.value,'$.id')=? AND json_extract(v.value,'$.background')");
  return {
    sessions: rows.map((row) => ({
      ...row,
      last: s.binding(project.id, row.agent as Agent)?.id === row.session || undefined,
      background: own.get(String(row.session)) ? true : undefined,
    })),
    missing: missing.length ? missing : undefined,
  };
}
export function find(id: string): { agent: Agent; session: Session } {
  const thread = threads(() => true).find((v) => v.session === id);
  if (thread) return { agent: 'codex', session: { id, cwd: thread.cwd } };
  const cwd = agents().find((a) => a.sessionId === id)?.cwd ?? folderOf(id);
  if (!cwd) throw Error('no Claude or Codex session ' + id + ' on this computer');
  return { agent: 'claude', session: { id, cwd } };
}
// Which session a new task goes to. Nexus never guesses between the sessions of the user.
export function choose(s: Store, project: Project, agent: Agent, choice: Choice, code = codeRunning) {
  if (isUuid(choice.session)) return { session: find(choice.session).session };
  if (choice.session) return {};
  const last = s.binding(project.id, agent);
  if (last) return { session: last };
  if (!code()) return {};
  const user = list(s, project, agent).sessions.filter((v: any) => !v.background && (agent === 'codex' || v.open));
  return user.length ? { candidates: user } : {};
}
export async function create(s: Store, project: Project, agent: Agent, choice: Choice = {}, cwd = home(project)): Promise<Session> {
  if (agent === 'codex') {
    const rpc = await server(cwd);
    let id;
    try {
      id = await createThread(rpc, { cwd, name: '[Vmax] ' + project.id, model: choice.model, effort: choice.effort });
    } finally {
      rpc.close();
    }
    const session = { id, cwd };
    await show(s, 'codex', session);
    return session;
  }
  const before = Date.now();
  await openCode(cwd, 'vscode://anthropic.claude-code/open');
  // The extension focuses an empty tab that is already open instead of making another one. Use it only
  // when it is the one empty Claude session in this folder. A cold start took 20 seconds and more.
  for (let i = 0; Date.now() < before + 60000; i++) {
    let empty: ReturnType<typeof windows> = [];
    try {
      empty = windows(s.home).filter((v) => same(v.cwd, cwd) && v.turns === 0);
    } catch {
      // The list can time out while VS Code is starting.
    }
    const made = empty.filter((v) => v.started >= before),
      fresh = made.length || i < 3 ? made : empty;
    if (fresh.length > 1) break;
    if (fresh.length === 1) return { id: fresh[0].session, cwd };
    await delay(1000);
  }
  throw Error('no single new Claude session appeared in VS Code. Check that the folder is trusted there, then choose the session with --session ID');
}
