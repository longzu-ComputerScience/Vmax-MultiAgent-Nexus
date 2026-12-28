import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { bridgePaths, configure } from './bridge.ts';
import { agentName, message, type Agent, type Brief, type Budget, type Choice } from './common.ts';
import { ensure, ping } from './daemon.ts';
import { gate, version, type Snapshot, type Usage } from './provider.ts';
import { choose, create, find, list, move, show } from './session.ts';
import { Store, active, view, type Goal } from './store.ts';

const str = { type: 'string' } as const,
  flag = { type: 'boolean' } as const,
  many = { type: 'string', multiple: true } as const;
const options = {
  to: str, text: str, file: str, context: str, key: str, session: many, model: many, effort: many,
  turns: str, minutes: str, workspace: str, name: str, since: str, timeout: str, home: str,
  always: flag, now: flag, force: flag, full: flag, refresh: flag, help: { type: 'boolean', short: 'h' },
} as const;
type Values = ReturnType<typeof parseArgs<{ options: typeof options; allowPositionals: true }>>['values'];

const need = (v: string | undefined, what: string) => {
  if (!v) throw Error('missing ' + what + ', see guide');
  return v;
};
// A message arrives as it was written or not at all.
function read(path: string) {
  const data = readFileSync(resolve(path));
  let out;
  try {
    out = new TextDecoder(data[0] === 0xff && data[1] === 0xfe ? 'utf-16le' : 'utf-8', { fatal: true }).decode(data);
  } catch {
    throw Error(path + ' is not UTF-8 text. Nothing was sent. Save it as UTF-8');
  }
  if (!out.trim()) throw Error(path + ' is empty. Nothing was sent');
  return out;
}
const useFile = 'Nothing was sent. Write the text to a UTF-8 file and use --file';
// Windows PowerShell 5.1 passes double quotes to a program without escaping them: words behind them
// get lost, the quotes vanish, or a last backslash swallows the options that follow. The command line
// kept by Windows still shows it.
export function intact(raw: string, text: string) {
  const plain = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const quoted = [text.replace(/(\\*)"/g, '$1$1\\"'), text.replace(/"/g, '""')].map((s) => plain(s.replace(/\\+$/, '$&$&')));
  return new RegExp('["=](?:' + quoted.join('|') + ')"').test(raw) || (!/[ \t"]/.test(text) && new RegExp('(?:^|[\\s=])' + plain(text) + '(?:\\s|$)').test(raw));
}
function inline(text: string) {
  if (process.platform !== 'win32') return text;
  let raw;
  try {
    const ask = `[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(([wmi]'Win32_Process.Handle=${process.pid}').CommandLine))`;
    raw = Buffer.from(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ask], { encoding: 'utf8', timeout: 10000, windowsHide: true, stdio: 'pipe' }), 'base64').toString();
  } catch {
    throw Error('cannot check that the shell passed the text on unchanged. ' + useFile);
  }
  if (!intact(raw, text)) throw Error('the shell changed the text, Windows PowerShell does this to double quotes. ' + useFile);
  return text;
}
// Indentation of the first line can be code, so only the end is trimmed. There whitespace says nothing,
// and the Claude window recognizes its turn by the exact text.
const text = (v: Values) => [v.text && inline(v.text), v.file && read(v.file)].filter(Boolean).join('\n').trimEnd();
function context(v: string) {
  if (existsSync(v)) return read(v);
  if (/^[a-z]:[\\/]/i.test(v)) throw Error('no file ' + v + '. Nothing was sent');
  return inline(v);
}
function target(v?: string): Agent | undefined {
  if (v && v !== 'codex' && v !== 'claude') throw Error('--to codex or claude');
  return v as Agent | undefined;
}
// --model X, or --model claude=X --model codex=Y when both agents work. A session ID names its agent.
function choices(v: Values, agents: Agent[]) {
  const out: Record<Agent, Choice> = { codex: {}, claude: {} };
  for (const key of ['session', 'model', 'effort'] as const)
    for (const raw of v[key] ?? []) {
      const [, named, value] = /^(?:(codex|claude)=)?(.+)$/.exec(raw)!;
      const known = key === 'session' && !['new', 'background'].includes(value) ? find(value).agent : undefined;
      if (key === 'model' && !named && agents.length > 1) throw Error('two agents work here: --model claude=NAME or --model codex=NAME');
      if (known && (!agents.includes(known) || (named && named !== known))) throw Error('session ' + value + ' is a ' + agentName[known] + ' session');
      for (const agent of named ? [named as Agent] : known ? [known] : agents) out[agent][key] = value;
    }
  return out;
}
function budget(v: Values) {
  const out: Budget = {};
  for (const key of ['turns', 'minutes'] as const) {
    if (v[key] === undefined) continue;
    const n = Number(v[key]);
    if (!(n > 0)) throw Error('--' + key + ' needs a number');
    out[key] = n;
  }
  return out;
}
const brief = (row: any) => {
  const { agent, session, name, cwd, open, status, last, background, surface, reload, updated, model, effort, approval } = row;
  return { agent, session, name, cwd, open, status, last, background, surface, reload, model, effort, approval, updated: updated && new Date(updated).toISOString().slice(0, 16) };
};
async function send(s: Store, v: Values, where: string) {
  const project = s.find(where),
    to = (v.to ?? 'codex') as Brief['to'];
  if (!['codex', 'claude', 'claude+codex'].includes(to)) throw Error('--to codex, claude or claude+codex');
  const agents = to.split('+') as Agent[],
    request = need(text(v), '--text or --file'),
    chosen = choices(v, agents),
    sessions: Goal['sessions'] = {};
  const open: object[] = [];
  for (const agent of agents) {
    const found = choose(s, project, agent, chosen[agent]);
    if (found.session) sessions[agent] = found.session;
    open.push(...(found.candidates ?? []).slice(0, 6).map(brief));
  }
  if (open.length)
    return {
      sent: false,
      choose: 'Sessions are open for this project and none was used before. Repeat the same command with --session ID (the user picks), --session new (a new one in VS Code) or --session background (no window). It is remembered for the next task.',
      project: project.id,
      sessions: open,
    };
  return s.send(project.id, { text: request, ...(v.context ? { context: context(v.context) } : {}), to, ...chosen, budget: budget(v) }, sessions, v.key);
}
function reply(s: Store, v: Values, id: string) {
  const g = s.goal(id),
    to = target(v.to) ?? g.agent,
    chosen = choices(v, [to])[to];
  const { session, ...rest } = chosen;
  const named = session && !['new', 'background'].includes(session) ? find(session).session : undefined;
  return s.reply(id, text(v), target(v.to), {
    ...(Object.keys(chosen).length ? { choice: { ...rest, ...(session && !named ? { session } : {}) } } : {}),
    ...(named ? { session: named } : {}),
    ...(Object.keys(budget(v)).length ? { budget: budget(v) } : {}),
    key: v.key,
    now: v.now,
  });
}
// What is needed to judge and explain a result. Every extra kilobyte is paid for in the conversation
// that reads it, so the rest is in --full.
function report(s: Store, g: Goal, full: boolean) {
  const runs = s.db.prepare('SELECT * FROM runs WHERE goal=? ORDER BY started,rowid').all(g.id) as any[];
  const tokens: Record<string, Record<string, number>> = {};
  for (const r of runs)
    for (const [k, n] of Object.entries((r.usage ? JSON.parse(r.usage) : {}) as Usage))
      if (typeof n === 'number') (tokens[r.provider] ??= {})[k.replace('_tokens', '')] = (tokens[r.provider][k.replace('_tokens', '')] ?? 0) + n;
  const files = g.changes?.files ?? [];
  const other = (Object.keys(g.answers) as Agent[]).filter((a) => a !== g.agent);
  return {
    ...view(g),
    answer: g.answers[g.agent],
    otherAnswer: other.length && !full ? agentName[other[0]] + ' also answered, see --full' : undefined,
    answers: full ? g.answers : undefined,
    // Seen from outside during the task, so edits of the user in that time are in it too.
    changed: files.length > 40 && !full ? [...files.slice(0, 40), '+' + (files.length - 40) + ' more'] : files.length ? files : undefined,
    git: g.changes?.git.length ? g.changes.git : undefined,
    legacy: g.legacy,
    runs: full
      ? runs.map((r) => ({ ...r, usage: r.usage && JSON.parse(r.usage), quota: r.quota && JSON.parse(r.quota) }))
      : runs.map((r) => [r.provider, r.model, r.effort, r.surface, r.state, Math.round(((r.ended ?? Date.now()) - r.started) / 1000) + 's'].filter(Boolean).join(' ')),
    tokens,
    request: full ? g.brief : undefined,
  };
}
function guide(s: Store) {
  const quota = (agent: Agent) => {
    const q = JSON.parse(s.meta('quota-' + agent) || 'null') as Snapshot | null;
    return q && { state: q.state, used: q.windows?.map((w) => w.kind + ' ' + w.percent + '%').join(', '), minutesOld: Math.round((Date.now() - q.at) / 60000) };
  };
  return {
    version,
    what: 'Vmax Multi-Agent Nexus (Vmax Nexus) carries messages between you, Claude and Codex. Agents work in the user folders with the tools and permissions the user gave them. Nexus adds no rules, checks or limits.',
    send: 'send PROJECT_OR_FOLDER --to codex|claude|claude+codex --file ABS.txt [--context ABS.txt]. Write the files with your file tool, UTF-8. --text "..." only for a short line without double quotes, PowerShell breaks them. The agent does not see the chat. If the message of the user is already the task for the agent, pass it on unchanged. If the task took shape over several messages or the message also talks to you, write the task yourself: goal, last decisions, limits, exact details, no chat history, no words meant for you. Never both versions. Context: only your own findings and suggestions, with sources. Repeating the same command after a lost connection is safe.',
    workflows:
      'codex: Codex does everything. claude: Claude does everything. claude+codex: Claude researches and plans, Codex carries out; Claude decides whether the result comes back to it or goes to you. Take what the user asked for, else the best fit for quality, total cost and time. One agent is enough for most work. No extra review unless the user wants one.',
    sessions:
      'sessions PROJECT. Choose with --session ID|new|background, once; the next task continues in the same session. If send returns "choose", show the list to the user. session new PROJECT --to AGENT opens a new one, session open ID shows one in VS Code.',
    surface:
      'A session works in its VS Code tab (surface: panel) or without a window (surface: background), and stays there: Nexus never changes it by itself. surface GOAL panel|background moves it, same session and history: a running turn is stopped, the tab is opened or refreshed, the work goes on. Run it only when the user asked for it or agreed. "decide" in a result means that Nexus waits for this decision: tell the user the reason, ask, then run it. wait GOAL shows where it really goes on.',
    choice: 'Optional: --model, --effort (for two agents claude=X, codex=Y), else the own setting of the session or user. Limits only if the user named them: --turns, --minutes.',
    follow: 'wait GOAL --timeout 25, status [GOAL], report GOAL [--full], events GOAL --since N.',
    reply: 'reply GOAL --file ABS.txt [--to codex|claude]: follow-up work or an answer to a question. Write only what is new, in terms the agent knows. --to the other agent passes the last answer on, but not your replies in between: say what changed. While the agent works there are two cases. The user wants to add to or change the running work: reply GOAL --now --file ABS.txt stops the turn and sends the text at once in the same session. The user wants it done afterwards: without --now it waits for the end of the turn. Never cancel and send a new task for this.',
    states:
      'NEEDS_INPUT: read the report, then reply. NEEDS_APPROVAL: the agent asks for something its permission mode does not cover; show it to the user, then approve GOAL [--always] or deny GOAL [--text why]. In VS Code sessions the user answers there. WAITING_*: goes on by itself. BLOCKED, PAUSED: resume GOAL. pause|cancel GOAL.',
    upkeep: 'doctor --refresh (sign-in and quota), projects, project add FOLDER [--name N] [--workspace FOLDER].',
    projects: s.projects().map((p) => p.id),
    quota: { codex: quota('codex'), claude: quota('claude') },
    recent: s.list(4).map(view),
  };
}
async function main() {
  const { values: v, positionals } = parseArgs({ allowPositionals: true, options });
  const [cmd = 'guide', a, b] = v.help ? ['guide'] : positionals;
  // Never dropped in silence: it is what a shell makes of a text with double quotes.
  const extra = v.help ? undefined : positionals[['project', 'session', 'surface'].includes(cmd) ? 3 : 2];
  if (extra !== undefined) throw Error('unexpected argument "' + extra.slice(0, 40) + '". If it is part of the text, the shell cut the text at a double quote. ' + useFile);
  if (cmd === 'bridge' && a === 'paths') return bridgePaths(new Store(v.home).home);
  const s = new Store(v.home);
  // Whatever waits is taken up again by any command.
  const wake = async <T extends object>(result: T) => {
    const work = s.db.prepare("SELECT 1 FROM goals WHERE state NOT IN ('COMPLETED','CANCELLED','PAUSED','BLOCKED','NEEDS_INPUT') LIMIT 1").get();
    if (work && !(await ensure(s))) return { ...result, warning: 'the Nexus process did not start. See ' + join(s.home, 'daemon.err') };
    return result;
  };
  const goal = () => need(a, 'GOAL');
  switch (cmd) {
    case 'guide':
      return wake(guide(s));
    case 'send':
      return wake(await send(s, v, need(a, 'PROJECT or folder')));
    case 'reply':
      return wake(reply(s, v, goal()));
    case 'approve':
    case 'deny':
      return wake(s.answer(goal(), { allow: cmd === 'approve', session: v.always, text: text(v) || undefined }));
    case 'pause':
    case 'cancel':
      return wake(s.stop(goal(), cmd, v.force));
    case 'resume':
      return wake(s.resume(goal()));
    case 'surface':
      if (b !== 'panel' && b !== 'background') throw Error('surface GOAL panel|background');
      return wake(await move(s, goal(), b));
    case 'status':
      return wake(a ? view(s.goal(a)) : { goals: s.list().map(view) });
    case 'report':
      return report(s, s.goal(goal()), !!v.full);
    case 'wait': {
      const end = Date.now() + Math.min(600, Math.max(0, Number(v.timeout ?? 20))) * 1000;
      let g = s.goal(goal());
      while (['QUEUED', 'RUNNING', 'STOPPING'].includes(g.state) && Date.now() < end) {
        await wake({});
        await delay(500);
        g = s.goal(g.id);
      }
      return active.includes(g.state) ? view(g) : report(s, g, false);
    }
    case 'events': {
      const since = Number(v.since ?? 0) || 0;
      const rows = s.db.prepare('SELECT * FROM events WHERE seq>? AND (goal=? OR ? IS NULL) ORDER BY seq LIMIT 40').all(since, a ?? null, a ?? null);
      return { cursor: rows.at(-1)?.seq ?? since, events: rows.map((r) => ({ seq: r.seq, goal: r.goal, ts: r.ts, kind: r.kind, data: JSON.parse(String(r.data)) })) };
    }
    case 'projects':
      return { projects: s.projects() };
    case 'project':
      if (a !== 'add') throw Error('project add FOLDER [--name N] [--workspace FOLDER]');
      return s.locate(need(b, 'folder'), v.workspace, v.name);
    case 'sessions': {
      const project = s.find(need(a, 'PROJECT or folder')),
        found = list(s, project, target(v.to));
      return { ...project, ...found, sessions: found.sessions.map(brief) };
    }
    case 'session': {
      if (a === 'open') {
        const { agent, session } = find(need(b, 'session ID'));
        await show(s, agent, session);
        return { opened: session, agent };
      }
      if (a !== 'new') throw Error('session new PROJECT --to AGENT, or session open ID');
      const project = s.find(need(b, 'PROJECT or folder')),
        agent = target(need(v.to, '--to codex or claude'))!,
        session = await create(s, project, agent, choices(v, [agent])[agent]);
      s.bind(project.id, agent, session);
      s.move(session.id, 'panel');
      return { agent, session: session.id, cwd: session.cwd };
    }
    case 'doctor': {
      const check = async (agent: Agent) => {
        if (v.refresh) s.set('quota-' + agent, JSON.stringify(await gate(agent)));
        return JSON.parse(s.meta('quota-' + agent) || 'null');
      };
      const [codex, claude] = await Promise.all([check('codex'), check('claude')]);
      return { version, node: process.version, home: s.home, daemon: await ping(s), codex, claude, cached: !v.refresh };
    }
    case 'bridge':
      if (a !== 'install' && a !== 'remove') throw Error('bridge install, remove or paths');
      return configure(s.home, join(process.env.VMAX_CODE_PROFILE ? join(process.env.VMAX_CODE_PROFILE, 'code') : join(process.env.APPDATA!, 'Code'), 'User', 'settings.json'), a === 'remove');
    case 'stop': {
      const pid = await ping(s);
      if (pid) s.set('stop', String(pid));
      return { stopRequested: !!pid };
    }
    default:
      throw Error('unknown command ' + cmd + ', see guide');
  }
}
try {
  console.log(JSON.stringify(await main()));
} catch (e) {
  console.log(JSON.stringify({ ok: false, error: message(e) }));
  process.exitCode = 1;
}
