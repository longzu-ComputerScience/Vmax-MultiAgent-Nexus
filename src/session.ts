import { spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { cleanEnv } from './adapters.ts';
import { agents, claudeRows } from './bridge.ts';
import { codexAccess, codexRows, createThread, server, uuid } from './codex-server.ts';
import { binding, boundElsewhere } from './panel.ts';
import { sessionDirs } from './places.ts';
import { globalPolicy, localPath, same } from './policy.ts';
import type { Store } from './store.ts';
import { stepOf } from './workflow.ts';
import { treePath } from './workspace.ts';

async function open(cwd: string, uri: string, profile?: string) {
  const bin = join(process.env.LOCALAPPDATA!, 'Programs', 'Microsoft VS Code', 'Code.exe');
  if (!existsSync(bin)) throw Error('VS Code launcher not found');
  const env = profile
    ? [
        '--user-data-dir',
        realpathSync(join(localPath(profile), 'code')),
        '--extensions-dir',
        realpathSync(join(profile, 'extensions')),
      ]
    : [];
  for (const args of [[cwd], ['--open-url', uri]]) {
    const child = spawn(bin, [...env, ...args], {
      cwd,
      // Hiding applies to the first window of a GUI program too: a cold start left the folder
      // window invisible and the URI went to an empty one.
      windowsHide: false,
      env: cleanEnv(),
      stdio: 'ignore',
      detached: true,
    });
    await new Promise<void>((ok, bad) => {
      child.once('spawn', ok);
      child.once('error', bad);
    });
    child.unref();
    await delay(1100);
  }
}
export async function sessions(
  s: Store,
  op: string,
  project: string,
  id?: string,
  requested?: string,
  goal?: string,
  profile?: string,
  lease?: string,
) {
  const { repo, policy } = s.project(project);
  const g = goal ? s.goal(goal) : undefined;
  if (g && (g.project !== project || !g.p.place)) throw Error('goal workspace not available');
  const tree = g?.p.place === 'worktree' ? treePath(s.home, g.p.key) : repo;
  const dirs = sessionDirs({ repo, policy }, tree);
  // Hub sessions start where the user works. A Codex one gets its write access from the Hub, so it
  // starts in the repository and cannot reach the rest of the workspace.
  let cwd = tree;
  const step = g && stepOf(g.p);
  const runtime = requested ?? step?.runtime;
  const provider = z.enum(['codex', 'claude']).parse(runtime ?? 'codex');
  if (
    !policy.panel ||
    !policy.native ||
    globalPolicy(s.home).panel === false ||
    g?.brief.policy.panel === false
  )
    throw Error('project panel permission required');
  const list = (p: string) =>
    p === 'claude'
      ? claudeRows(s.home, dirs)
      : dirs.flatMap(codexRows).map(({ policy, ...v }) => ({ ...v, access: codexAccess(policy, v.cwd) }));
  if (op === 'list') {
    const rows = [],
      unavailable = [];
    for (const p of runtime ? [provider] : ['claude', 'codex']) {
      try {
        for (const row of list(p)) rows.push({ ...row, boundTo: boundElsewhere(s, row.session, project), needsReload: ('bridge' in row && row.bridge < 6) || undefined });
      } catch {
        unavailable.push(p);
      }
    }
    return {
      repo: tree,
      workspace: dirs[1],
      sessions: rows,
      unavailable,
      bindings: s.db.prepare('SELECT * FROM bindings WHERE project=?').all(project),
    };
  }
  if (op === 'unbind') {
    return {
      removed: Number(
        s.db
          .prepare('DELETE FROM bindings WHERE project=? AND (provider=? OR ? IS NULL)')
          .run(project, provider, runtime ?? null).changes,
      ),
    };
  }
  if (!['bind', 'open', 'new'].includes(op)) throw Error('expected session list, bind, unbind, open or new');
  if (op !== 'open' && goal && g?.p.delivery) throw Error('delivery unresolved. Inspect native session');
  const global = globalPolicy(s.home);
  if ([global, policy].some((layer) => layer.providers && !layer.providers.includes(provider)))
    throw Error('provider outside policy');
  let selected = id && uuid(id);
  let which = provider;
  const saved = binding(s, project, provider);
  if (op === 'new') {
    if (
      s.db
        .prepare(
          "SELECT 1 FROM goals WHERE json_extract(data,'$.project')=? AND json_extract(data,'$.p.delivery.provider')=?",
        )
        .get(project, provider)
    )
      throw Error('resolve existing delivery before creating a new session');
    if (provider === 'claude') cwd = dirs[1] ?? tree;
    if (id || (g && g.state !== 'WAITING_SESSION' && (!lease || lease !== g.owner)))
      throw Error('new needs idle workspace or waiting goal');
    if (provider === 'codex') {
      const rpc = await server(s.home);
      try {
        selected = await createThread(
          rpc,
          cwd,
          step ?? { role: 'research', runtime: provider, model: 'gpt-6.2-sol', effort: 'medium' },
          '[VMax] ' + project,
          !!g?.p.rights.web,
          // The project lets agents edit this checkout, so its new session can do that too.
          !!policy.checkout && global.checkout !== false,
        );
      } finally {
        rpc.close();
      }
    } else {
      const before = Date.now();
      await open(cwd, 'vscode://anthropic.claude-code/open', profile);
      // The extension focuses an empty tab that is already open instead of making another one.
      // Use that tab only when it is the one empty, unbound Claude session in this folder.
      const bound = (id: string) => !!s.db.prepare('SELECT 1 FROM bindings WHERE session=?').get(id);
      // A cold start of VS Code took 20 seconds and more.
      for (let i = 0; Date.now() < before + 40000; i++) {
        let empty: ReturnType<typeof claudeRows>;
        try {
          empty = claudeRows(s.home, cwd).filter((row) => row.turns === 0);
        } catch {
          // The list can time out while VS Code is starting. The window is open, so look again.
          await delay(1000);
          continue;
        }
        const made = empty.filter((row) => row.started >= before);
        const fresh = made.length || i < 3 ? made : empty.filter((row) => !bound(row.session));
        if (fresh.length > 1) break;
        if (fresh.length === 1) {
          selected = uuid(fresh[0].session);
          break;
        }
        await delay(1000);
      }
      if (!selected)
        throw Error('no unique new Claude panel. Check folder trust, bridge and session list before binding');
    }
    s.db.prepare('INSERT INTO native_sessions VALUES(?,?,?,?)').run(provider, selected, cwd, Date.now());
  } else {
    if (!selected && op === 'open' && saved && dirs.some((dir) => same(String(saved.cwd), dir))) selected = uuid(saved.session);
    if (!selected) throw Error('session ID required');
    const known = s.db
      .prepare(
        // Made by the Hub, chosen by the user, or already used for work of this project.
        `SELECT provider,cwd FROM native_sessions WHERE id=? UNION SELECT provider,cwd FROM bindings WHERE session=?
         UNION SELECT json_extract(e.data,'$.provider'),json_extract(e.data,'$.cwd') FROM events e JOIN goals g ON g.id=e.goal
         WHERE e.kind='dispatch' AND json_extract(g.data,'$.project')=? AND json_extract(e.data,'$.session')=? AND json_extract(e.data,'$.cwd') IS NOT NULL`,
      )
      .all(selected, selected, project, selected)
      .find((v) => dirs.some((dir) => same(String(v.cwd), dir)));
    if (!runtime) {
      if (known) which = z.enum(['codex', 'claude']).parse(known.provider);
      else {
        try {
          which = dirs.flatMap(codexRows).some((v) => v.session === selected) ? 'codex' : 'claude';
        } catch {
          which = 'claude';
        }
      }
    }
    if ([global, policy].some((layer) => layer.providers && !layer.providers.includes(which)))
      throw Error('provider outside policy');
    const row = known?.provider === which ? known : list(which).find((v) => v.session === selected);
    if (!row) throw Error('unknown session or wrong provider/workspace. Sessions of this project are open in ' + dirs.join(' or '));
    cwd = String(row.cwd);
    const other = op === 'bind' && boundElsewhere(s, selected, project);
    if (other) throw Error('this session is bound to project ' + other + '. Choose another session, or unbind it there first');
  }
  if (op === 'open' && which === 'claude' && agents().some((a) => a.sessionId === selected))
    return {
      provider: which,
      session: selected,
      project,
      cwd,
      action: 'already open, reuse the existing window',
    };
  if (op === 'open' || (op === 'new' && which === 'codex')) {
    await open(
      cwd,
      which === 'codex'
        ? 'vscode://openai.chatgpt/local/' + selected
        : 'vscode://anthropic.claude-code/open?session=' + selected,
      profile,
    );
  }
  s.tx(() => {
    if (
      lease &&
      goal &&
      (s.goal(goal).owner !== lease || s.goal(goal).effect || s.goal(goal).state === 'CANCELLED')
    )
      throw Error('session request superseded');
    if (op !== 'open')
      s.db
        .prepare(
          `INSERT INTO bindings VALUES(?,?,?,?,?,?,NULL) ON CONFLICT(project,provider) DO UPDATE SET
     session=excluded.session,cwd=excluded.cwd,place=excluded.place,confirmed=excluded.confirmed,used=NULL`,
        )
        .run(project, which, selected!, cwd, g?.p.place ?? 'checkout', Date.now());
    for (const row of s.db
      .prepare("SELECT id FROM goals WHERE state='WAITING_SESSION' AND json_extract(data,'$.project')=?")
      .all(project)) {
      const waiting = s.goal(String(row.id));
      waiting.due = 0;
      s.save(waiting);
    }
  });
  return { provider: which, session: selected, project, cwd, action: op };
}
