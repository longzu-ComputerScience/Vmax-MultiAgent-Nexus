import { spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { cleanEnv } from './adapters.ts';
import { agents, claudeRows } from './bridge.ts';
import { codexAccess, codexRows, createThread, same, server, uuid } from './codex-server.ts';
import { binding } from './panel.ts';
import { globalPolicy, localPath } from './policy.ts';
import type { Store } from './store.ts';
import { stepOf } from './workflow.ts';
import { treePath } from './workspace.ts';

const install = () => join(process.env.LOCALAPPDATA!, 'Programs', 'Microsoft VS Code');
// Seen on 2026-12-20: with a staged update the launcher started and exited without a window or log.
const updating = () => existsSync(join(install(), 'updating_version'));
async function open(cwd: string, uri: string, profile?: string) {
  const bin = join(install(), 'Code.exe');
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
      windowsHide: true,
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
  const cwd = g?.p.place === 'worktree' ? treePath(s.home, g.p.key) : repo;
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
      ? claudeRows(s.home, cwd)
      : codexRows(cwd).map(({ policy, ...v }) => ({ ...v, access: codexAccess(policy, cwd) }));
  if (op === 'list') {
    const rows = [],
      unavailable = [];
    for (const p of runtime ? [provider] : ['claude', 'codex']) {
      try {
        rows.push(...list(p));
      } catch {
        unavailable.push(p);
      }
    }
    return {
      cwd,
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
      for (let i = 0; i < 10; i++) {
        const empty = claudeRows(s.home, cwd).filter((row) => row.turns === 0);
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
        throw Error(
          'no unique new Claude panel. ' +
            (updating()
              ? 'VS Code has an update waiting and may not open windows until it restarts. Restart VS Code, then retry'
              : 'Check folder trust, bridge and session list before binding'),
        );
    }
    s.db.prepare('INSERT INTO native_sessions VALUES(?,?,?,?)').run(provider, selected, cwd, Date.now());
  } else {
    if (!selected && op === 'open' && saved && same(String(saved.cwd), cwd)) selected = uuid(saved.session);
    if (!selected) throw Error('session ID required');
    const known = s.db
      .prepare(
        'SELECT provider FROM native_sessions WHERE id=? AND cwd=? UNION SELECT provider FROM bindings WHERE session=? AND cwd=?',
      )
      .get(selected, cwd, selected, cwd);
    if (!runtime) {
      if (known) which = z.enum(['codex', 'claude']).parse(known.provider);
      else {
        try {
          which = codexRows(cwd).some((v) => v.session === selected) ? 'codex' : 'claude';
        } catch {
          which = 'claude';
        }
      }
    }
    if ([global, policy].some((layer) => layer.providers && !layer.providers.includes(which)))
      throw Error('provider outside policy');
    if (known?.provider !== which && !list(which).some((v) => v.session === selected))
      throw Error('unknown session or wrong provider/workspace');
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
