import { configure, bridgePaths } from './bridge.ts';
import { sessions } from './session.ts';
import { settle } from './panel.ts';
import { detect } from './detect.ts';
import { parseArgs } from 'node:util';
import { existsSync, realpathSync, lstatSync, readFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Store, view, active, type Goal } from './store.ts';
import { reviewOnly, work } from './workflow.ts';
import { ensure, ping } from './daemon.ts';
import { gate, type Snapshot } from './adapters.ts';
import { changedSince, commitGoal, message, release, reverify } from './runner.ts';
import { restrictions, name } from './contracts.ts';
import { globalPolicy, localPath, redact } from './policy.ts';
import { accept, cleanTree, overlap, treePath } from './workspace.ts';

function required(v?: string) {
  if (!v) throw Error('missing argument, see guide');
  return v;
}
function file(p: string) {
  p = resolve(localPath(p));
  if (
    /(?:^|[\\/])(?:\.env[^\\/]*|\.codex|\.claude|\.ssh|\.aws|auth\.json|kaggle\.json|credentials[^\\/]*|secrets?[^\\/]*|.*\.pem)(?:[\\/]|$)/i.test(
      p,
    ) ||
    !/\.(txt|json|md)$/i.test(p)
  )
    throw Error('use absolute path to brief, policy or note');
  if (realpathSync(p) !== p) throw Error('use a canonical file path without links');
  const stat = lstatSync(p);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 96000) throw Error('expected small regular file');
  return readFileSync(p, 'utf8').replace(/^\uFEFF/, '');
}
// What the coordinator needs to judge and explain a result. Each extra kilobyte is paid for in
// the ChatGPT conversation, so run internals are only included with --full.
function summary(s: Store, g: Goal) {
  const full = report(s, g);
  const p = g.p as any;
  const add = (key: string) => {
    const known = full.runs.map((r: any) => r.usage?.[key]).filter((v) => typeof v === 'number');
    return known.length ? known.reduce((a, b) => a + b, 0) : null;
  };
  return {
    id: full.id,
    project: full.project,
    revision: full.revision,
    state: full.state,
    reason: full.reason,
    accepted: p.accepted === p.commit ? p.commit : undefined,
    commit: full.commit,
    branch: full.commit && 'branch' in full ? full.branch : undefined,
    base: full.commit && full.base,
    // Files that had uncommitted changes of the user before the task, and Git state that moved.
    alsoChangedBefore: p.checkout?.before && !p.checkout.readOnly ? overlap(p.checkout, p.candidate?.changes ?? []) : undefined,
    copiesBefore: 'copies' in full ? full.copies : undefined,
    git: p.candidate?.git,
    place: full.place,
    tree: 'tree' in full ? full.tree : undefined,
    verified: full.verified,
    work: p.native ? work(p) : undefined,
    attempts: full.attempts && full.attempts.length > 1 ? full.attempts.map((a: any) => a.summary) : undefined,
    changes: full.changes?.map((c: any) => (c.oid ? '' : 'deleted ') + c.path),
    ignored: p.candidate?.ignored,
    outOfScope: p.candidate?.violations,
    answer: full.answer,
    review: full.review,
    feedback: full.state === 'COMPLETED' ? undefined : full.feedback || undefined,
    lastError: full.state === 'COMPLETED' ? undefined : full.runs.findLast((r: any) => r.report)?.report,
    runs: full.runs.map((r: any) =>
      [r.role, r.provider, r.model, r.effort, r.surface, r.mode, r.state, Math.round(((r.ended ?? Date.now()) - r.started) / 1000) + 's'].join(' '),
    ),
    tokens: {
      input: add('input_tokens'),
      cached: add('cached_input_tokens'),
      output: add('output_tokens'),
      unknownRuns: full.unknownUsage || undefined,
    },
    elapsedSeconds: Math.round(full.elapsedMs / 1000),
    next:
      full.state === 'COMPLETED' && p.checkout?.before
        ? p.route === 'research' || !full.changes?.length
          ? undefined
          : full.commit
            ? 'The work is committed on the user branch. Explain the result. Follow-up work: goal amend.'
            : 'The work is in the user repository, uncommitted. Nothing to accept. Commit only if the user asks: goal commit. Follow-up work: goal amend.'
        : full.state === 'COMPLETED' && full.commit && p.accepted !== full.commit
        ? 'Explain the result. If the user wants it on their branch: goal accept. Follow-up work: goal amend.'
        : p.native && reviewOnly(p) && !active.includes(full.state)
          ? 'The work is done and checked, only the independent review waits. Judge the evidence: wait, or goal skip-review to finish without it.'
          : undefined,
  };
}
function report(s: Store, g: Goal) {
  const runs = s.db.prepare('SELECT * FROM runs WHERE goal=? ORDER BY started,rowid').all(g.id);
  const p = g.p as any;
  const key = p.key ?? g.id + '-v' + g.rev;
  const tree = p.checkout ? g.repo : treePath(s.home, key);
  const copies = join(s.home, 'runs', key + '-before');
  const workspace = existsSync(join(tree, '.git'))
    ? {
        tree,
        branch: p.checkout
          ? p.checkout.before
            ? p.checkout.ref.replace('refs/heads/', '')
            : p.route === 'research'
              ? undefined
              : 'vmax/' + key
          : 'vmax/' + key,
        ...(existsSync(copies) ? { copies } : {}),
      }
    : {};
  return {
    caveats: p.review?.concerns,
    ...view(g),
    objective: g.brief.objective,
    base: g.base,
    ...workspace,
    external: s.db.prepare('SELECT id,state,note FROM jobs WHERE goal=? AND rev=?').get(g.id, g.rev),
    commit: p.commit,
    baseline: p.baseline?.summary,
    verified: p.current?.summary,
    verificationId: p.current?.id,
    answer: p.answer ?? p.research,
    changes: p.candidate?.changes,
    checks: p.current?.details,
    unknownUsage: runs.filter((r) => !r.usage).length,
    weightedByModel: Object.fromEntries(
      [...new Set(runs.map((r) => r.model).filter(Boolean))].map((model) => {
        const values = runs.filter((r) => r.model === model).map((r) => r.weighted);
        return [
          String(model),
          values.every((x) => typeof x === 'number')
            ? values.reduce<number>((sum, x) => sum + Number(x), 0)
            : null,
        ];
      }),
    ),
    observations: p.observations?.slice(0, 600),
    citations: p.route === 'research' ? p.plan?.evidence_used : undefined,
    review: p.review,
    feedback: p.feedback?.slice(0, 800),
    attempts: p.native
      ? p.rounds.map((v: { id: string; passed: boolean; summary: string }) => ({
          id: v.id,
          passed: v.passed,
          summary: v.summary,
        }))
      : undefined,
    runCount: runs.length,
    runs: runs.map(({ report, ...r }) => ({
      ...r,
      ...Object.fromEntries(
        ['usage', 'session_usage', 'quota_before', 'quota_after', 'items'].map((k) => [
          k,
          r[k] ? JSON.parse(String(r[k])) : null,
        ]),
      ),
      report: r.state !== 'RETURNED' && report ? String(report).slice(0, 700) : undefined,
    })),
    elapsedMs: g.updated - g.created,
    ledger: p.experiments
      ?.slice(-6)
      .map((e: any) => ({ id: e.id, stale: e.stale, verified: e.verification.summary, verdict: e.verdict })),
  };
}
function pending(s: Store) {
  return s.db.prepare("SELECT * FROM approvals WHERE state='PENDING' ORDER BY created LIMIT 20").all();
}
function guide(s: Store) {
  const quota = (key: string) => {
    const q = JSON.parse(s.meta(key) ?? 'null') as Snapshot | null;
    return q && { state: q.state, used5h: q.fiveHour === undefined ? null : q.fiveHour + '%', usedWeek: q.weekly === undefined ? null : q.weekly + '%', minutesOld: Math.round((Date.now() - q.at) / 60000) };
  };
  return {
    start:
      'You are the coordinator. Pass the user request on in their words plus decisions already made. For complex or uncertain work research first and add what you found with sources, as context the agent may question, not as a plan to follow. Full procedure: README_FOR_CHATGPT.md.',
    submit:
      'goal submit --project P --key K --brief-file ABS.json. Same K and brief after a lost connection, never a new K.',
    brief: {
      objective: 'user intent, constraints, what done means',
      runtime: 'codex | claude',
      acceptance: { criteria: 'behaviour that must hold', commands: ['named check from the project'] },
    },
    routing:
      'Answer yourself when the machine is not needed; status for progress; goal amend for follow-up work. Otherwise follow the user\'s choice, else pick one: 1 runtime codex (code, fixes, tests, also long work, when cheaper overall); 2 runtime claude (research, writing, design, slides, documents); 3 steps [{role:research,runtime:claude},{role:implement,runtime:codex}] when the work needs research first or results decide the next step. In 3 Claude decides whether Codex reports to you or back to Claude, and when the rounds end. Quota never outranks fit: there is no percentage limit, a goal waits by itself only when a window is used up. Switch agent for quota only then or on a tie, and say so. No review by default; review:true only for hard to undo work the checks do not cover. You judge the final report.',
    place:
      'Agents work in the user repository on its current branch, with uncommitted changes in place. Finished means COMPLETED, not committed. Add "commit": true or a message to the brief only when the user asked for a commit. "place":"worktree" only when the user wants an isolated copy. Permission modes, sandbox, model and effort of an open session stay as the user set them.',
    research:
      'More research from Claude: goal amend G --research --note-file ABS.txt for a workflow 3 goal (also after COMPLETED). A workflow 1 goal waiting with "Codex asks for research:" needs a research goal to Claude, then approve ID --note-file with the answer.',
    register: 'project detect --repo ABS proposes a policy and the questions to ask. Then project add P --repo ABS --policy-file ABS.json. --repo may be the folder the user has open: when the Git repository is a folder in it, the policy gets "workspace". On a registered project: project access P --policy-file with {"workspace": ABS}.',
    follow:
      'status, goal report G [--full], goal events G --since N, inbox --since N, wait G --timeout 1. Never ask an agent for progress.',
    control:
      'goal amend G --note-file ABS.txt (also after COMPLETED, same session and repository), goal commit G [--note MESSAGE] when the user asks for a commit afterwards, goal accept G only for a worktree goal (ask first), goal pause|resume|cancel G, goal skip-review G when only the review waits, approvals, approve|deny ID. STOPPING means the native turn may still be running.',
    sessions:
      'session list|bind|new|open|unbind P [ID] --provider codex|claude. Needs panel:true. The list covers the repository and the workspace of the project. Several sessions: show name, started and status to the user and bind the ID they choose, never guess. boundTo means another project uses it, needsReload that its VS Code window must be reloaded once before it can take a task.',
    upkeep: 'doctor --refresh after an update or login problem, clean to remove finished worktrees and copies.',
    projects: s.db.prepare('SELECT id FROM projects ORDER BY id').all().map((r) => r.id),
    quota: { codex: quota('quota'), claude: quota('quotaClaude') },
    recent: s.list(4).map(view),
    pending: pending(s),
  };
}
function clean(s: Store) {
  const removed: string[] = [],
    kept: object[] = [];
  for (const row of s.db.prepare("SELECT id FROM goals WHERE state IN ('COMPLETED','CANCELLED')").all()) {
    const g = s.goal(String(row.id));
    if (g.owner || !g.p.key || !g.p.native) continue;
    if (g.p.checkout) {
      const copies = join(s.home, 'runs', g.p.key + '-before');
      if (existsSync(copies)) {
        rmSync(copies, { recursive: true, force: true });
        removed.push(g.p.key + '-before');
      }
      continue;
    }
    try {
      if (cleanTree(s.home, g.p.key, g.repo, g.p.commit ?? g.base, g.p.rights)) removed.push(g.p.key);
    } catch (e) {
      kept.push({ goal: g.id, tree: treePath(s.home, g.p.key), reason: message(e) });
    }
  }
  for (const name of readdirSync(s.home))
    if (/^doctor-\w{6}$/.test(name)) rmSync(join(s.home, name), { recursive: true, force: true });
  return { removed, kept };
}
async function main() {
  const str = { type: 'string' } as const;
  const { values: v, positionals: args } = parseArgs({
    allowPositionals: true,
    options: {
      repo: str,
      workspace: str,
      provider: str,
      goal: str,
      profile: str,
      project: str,
      key: str,
      'brief-file': str,
      'policy-file': str,
      'note-file': str,
      note: str,
      since: str,
      timeout: str,
      home: str,
      rev: str,
      help: { type: 'boolean', short: 'h' },
      research: { type: 'boolean' },
      refresh: { type: 'boolean' },
      full: { type: 'boolean' },
      'with-existing': { type: 'boolean' },
    },
  });
  const s = new Store(v.home);
  const [cmd = 'guide', sub, target, jobState] = v.help ? ['guide'] : args;
  const note = v['note-file'] ? file(v['note-file']) : (v.note ?? '');
  if (note.length > 24000) throw Error('note too long');
  const since = Number(v.since ?? 0);
  if (!Number.isSafeInteger(since) || since < 0) throw Error('invalid cursor');
  if (cmd === 'bridge') {
    if (sub === 'paths') return bridgePaths(s.home);
    if (!['install', 'remove'].includes(sub)) throw Error('expected bridge paths, install or remove');
    return configure(
      s.home,
      v.profile
        ? join(localPath(v.profile), 'code', 'User', 'settings.json')
        : join(process.env.APPDATA!, 'Code', 'User', 'settings.json'),
      sub === 'remove',
    );
  }
  if (cmd === 'session') {
    const response = await sessions(s, sub, required(target), jobState, v.provider, v.goal, v.profile);
    if (['new', 'bind', 'open'].includes(sub)) await ensure(s);
    return response;
  }
  if (cmd === 'ensure') return ensure(s);
  if (cmd === 'stop') {
    const pid = await ping(s);
    if (pid) s.set('stop', String(pid));
    return { stopRequested: !!pid };
  }
  if (cmd === 'doctor' || cmd === 'quota') {
    const read = async (runtime: 'codex' | 'claude') => {
      const key = runtime === 'codex' ? 'quota' : 'quotaClaude';
      if (!v.refresh) return JSON.parse(s.meta(key) ?? 'null');
      const dir = mkdtempSync(join(s.home, 'doctor-'));
      const { snapshot } = await gate(
        // Same profile as a real run, so the check covers sign-in, quota and tools.
        {
          role: 'research',
          runtime,
          model: runtime === 'codex' ? 'gpt-6.2-sol' : 'claude-sonnet-5-5',
          effort: 'medium',
        },
        dir,
        dir,
        100,
        new AbortController().signal,
      );
      // Windows keeps a folder busy for a moment after the provider exits. Never fail the check on it.
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
      } catch {}
      s.set(key, JSON.stringify(snapshot));
      return snapshot;
    };
    const [codex, claude] = await Promise.all([read('codex'), read('claude')]);
    return {
      node: process.version,
      home: s.home,
      daemon: await ping(s),
      codex,
      claude,
      cached: !v.refresh,
    };
  }
  if (cmd === 'clean') return clean(s);
  if (cmd === 'project' && sub === 'detect') return detect(localPath(required(v.repo)), s.home, v.workspace);
  if (cmd === 'goal' && sub === 'accept') {
    const g = s.goal(required(target));
    if (g.p.checkout?.before) throw Error('nothing to accept, the result is already in ' + g.repo);
    if (g.state !== 'COMPLETED' || !g.p.commit) throw Error('only a completed goal with a commit can be accepted');
    const result = accept(s.home, g.p.key, g.repo, g.p.commit, g.p.checkout);
    s.tx(() => {
      const live = s.goal(g.id);
      (live.p as { accepted?: string }).accepted = g.p.commit;
      s.save(live);
      s.record(live, 'accept', result);
    });
    return result;
  }
  if (cmd === 'goal' && sub === 'commit') {
    const g = s.goal(required(target)),
      { p } = g;
    if (g.state !== 'COMPLETED' || !p.checkout?.before || p.checkout.readOnly || !p.candidate?.changes.length)
      throw Error('only a completed goal with changes in the user repository can be committed');
    if (p.commit) throw Error('already committed: ' + p.commit);
    if (globalPolicy(s.home).commit === false || s.project(g.project).policy.commit === false)
      throw Error('commit is not allowed by the project policy');
    const shared = overlap(p.checkout, p.candidate.changes);
    if (shared.length && !v['with-existing'])
      throw Error(
        'these files already had uncommitted changes before the task: ' +
          shared.slice(0, 10).join(', ') +
          '. Ask the user, then add --with-existing to commit them together',
      );
    changedSince(g, 'the goal finished. Amend the goal, or let the user commit');
    const commit = commitGoal(g, note.trim() || undefined);
    if (!commit) throw Error('nothing left to commit, the changes are already in a commit');
    s.tx(() => {
      const live = s.goal(g.id);
      if (live.rev !== g.rev) return;
      live.p.commit = commit;
      s.save(live);
      s.record(live, 'commit', { commit });
    });
    return { commit, branch: p.checkout.ref.replace('refs/heads/', ''), files: p.candidate.changes.map((c) => c.path) };
  }
  if (cmd === 'project' && sub === 'access')
    return s.access(required(target), restrictions.parse(JSON.parse(file(required(v['policy-file'])))));
  if (cmd === 'project' && sub === 'add')
    return s.register(
      required(target),
      required(v.repo),
      restrictions.parse(JSON.parse(file(required(v['policy-file'])))),
    );
  if (cmd === 'projects')
    return {
      projects: s.db
        .prepare('SELECT id FROM projects ORDER BY id')
        .all()
        .map((r) => s.project(String(r.id))),
    };
  if (cmd === 'approvals') return { pending: pending(s) };
  if ((cmd === 'goal' && sub === 'events') || cmd === 'inbox') {
    const rows =
      cmd === 'inbox'
        ? s.db.prepare("SELECT * FROM events WHERE kind='state' AND seq>? ORDER BY seq LIMIT 20").all(since)
        : s.db
            .prepare('SELECT * FROM events WHERE goal=? AND seq>? ORDER BY seq LIMIT 20')
            .all(required(target), since);
    return {
      cursor: rows.at(-1)?.seq ?? since,
      events: rows.map((r) => ({
        ...r,
        data: ['brief', 'baseline'].includes(String(r.kind))
          ? { revision: r.rev }
          : JSON.parse(String(r.data)),
      })),
    };
  }
  if (cmd === 'goal' && sub === 'reconcile') {
    if (!note.trim())
      throw Error('confirm inspection of the native session, pending queue, processes and files with --note');
    // Only for a native turn whose end can never be observed. The normal path is automatic.
    const before = s.goal(required(target));
    if (before.state !== 'STOPPING') throw Error('goal is not waiting for a native turn to stop');
    const inspected = await settle(s, before).catch(() => ({ ended: false, reason: 'unreadable', usage: null }));
    return s.tx(() => {
      const g = s.goal(target);
      if (g.state !== 'STOPPING' || g.p.delivery?.key !== before.p.delivery?.key) throw Error('state changed, retry');
      s.record(g, 'operator-reconciliation', { note: redact(note), observed: inspected.reason, confirmed: inspected.ended });
      g.owner = null;
      g.pid = null;
      release(s, g, inspected.usage, 'unstarted' in inspected && inspected.unstarted === true);
      return view(g);
    });
  }
  if (cmd === 'goal' && sub === 'report')
    return (v.full ? report : summary)(s, s.goal(required(target)));
  if (cmd === 'goal' && sub === 'verify') return reverify(s, s.goal(required(target)));
  if (cmd === 'wait') {
    const end = Date.now() + Math.min(1800, Math.max(0, Number(v.timeout ?? 2) * 1000));
    let g = s.goal(required(sub));
    while (active.includes(g.state) && Date.now() < end) {
      await delay(100);
      g = s.goal(sub);
    }
    return view(g);
  }
  if (cmd === 'guide' || cmd === 'status' || (cmd === 'goal' && sub === 'status')) {
    const id = cmd === 'status' ? sub : target;
    const wake = s.db
      .prepare(
        "SELECT 1 FROM goals WHERE state IN ('QUEUED','WAITING_EXTERNAL','WAITING_QUOTA','WAITING_SESSION','STOPPING') OR json_extract(data,'$.owner') IS NOT NULL LIMIT 1",
      )
      .get();
    const daemon = wake ? await ensure(s) : { pid: await ping(s) };
    if (cmd === 'guide') return { ...guide(s), version: '0.7.0' };
    return id ? { ...view(s.goal(id)), daemon } : { goals: s.list().map(view), daemon };
  }
  let result;
  if (cmd === 'goal' && ['submit', 'create'].includes(sub))
    result = s.submit(required(v.project), required(v.key), JSON.parse(file(required(v['brief-file']))));
  else if (cmd === 'goal' && ['amend', 'pause', 'resume', 'cancel', 'skip-review'].includes(sub)) {
    if (sub === 'amend' && !v['brief-file'] && !note.trim()) throw Error('amend needs new brief or note');
    result = s.control(
      required(target),
      sub,
      note,
      v['brief-file'] ? JSON.parse(file(v['brief-file'])) : undefined,
      v.research ? 'research' : undefined,
    );
  } else if (cmd === 'approve' || cmd === 'deny') result = s.resolve(required(sub), cmd === 'approve', note);
  else if (cmd === 'checkpoint')
    result = s.checkpoint(required(sub), Number(v.rev), name.parse(target), required(jobState), note);
  else throw Error('unsupported command, see guide');
  return { ...result, daemon: await ensure(s) };
}
try {
  const data = await main();
  console.log(JSON.stringify(data, (_, v) => (typeof v === 'string' ? redact(v) : v)));
} catch (e) {
  console.log(JSON.stringify({ ok: false, error: e instanceof SyntaxError ? 'invalid JSON' : message(e) }));
  process.exitCode = 1;
}
