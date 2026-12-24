import { mkdirSync, readFileSync, writeFileSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ZodError } from 'zod';
import { infer, weighted, type Turn, type Snapshot, type Request } from './adapters.ts';
import { active, randomId, Store, type Goal } from './store.ts';
import { sameRights, authorize, checkedPath, globalPolicy, hash, redact, type Step } from './policy.ts';
import { applyTurn, next, outOfScope, noChange, prompt, releasable, stepOf, verified, type Outcome } from './workflow.ts';
import { boundElsewhere, panel, selection, sessionCwd, settle, type Delivery } from './panel.ts';
import { sessionDirs, whereabouts } from './places.ts';
import { mailbox } from './bridge.ts';
import { workflowHint } from './claude.ts';
import {
  absorb,
  checkout,
  commitTask,
  head,
  inspectCheckout,
  keepCopies,
  overlap,
  verifyRef,
  inspect,
  publish,
  setup,
  treePath,
} from './workspace.ts';
import { verifyNative } from './checks.ts';

export function message(e: unknown) {
  if (e instanceof ZodError)
    return (
      'schema error: ' +
      e.issues
        .slice(0, 5)
        .map((i) => i.path.join('.') + ' ' + i.code)
        .join(', ')
    );
  return redact(e instanceof Error ? e.message : 'operation failed').slice(0, 500);
}
function checkPolicy(s: Store, g: Goal) {
  const project = s.project(g.project);
  const rights = authorize(globalPolicy(s.home), project.policy, g.brief);
  if (project.repo !== g.repo || !sameRights(rights, g.p.rights))
    throw Error('policy changed, amend required');
  if (Date.now() >= g.deadline) throw Error('wall budget exhausted');
}
function checkEvidence(s: Store, g: Goal, scope: string) {
  const rows = s.db
    .prepare("SELECT id,digest,rev FROM runs WHERE goal=? AND rev BETWEEN ? AND ? AND state='RETURNED'")
    .all(g.id, g.p.native ? Number(g.p.key.split('-v')[1]) : g.rev, g.rev);
  for (const r of rows) {
    try {
      const path = checkedPath(s.home, 'runs/' + r.id + '/evidence.json');
      const entry = JSON.parse(readFileSync(path, 'utf8'));
      if ((r.rev !== g.rev || entry.scope === scope) && hash(entry) === r.digest) continue;
    } catch {
      // A missing or unreadable record invalidates this revision as well.
    }
    throw Error('stale or corrupted evidence ' + r.id);
  }
}
function scopeOf(g: Goal) {
  return hash([g.id + '-v' + g.rev, g.brief, g.base, g.p.rights.digest]);
}

export async function reverify(s: Store, g: Goal, verifyChecks = verifyNative) {
  if (g.state !== 'COMPLETED') throw Error('completed revision required');
  const scope = scopeOf(g),
    p = g.p;
  checkEvidence(s, g, scope);
  if (!p.native) {
    if (p.current?.passed !== true) throw Error('unverified revision');
    return { id: g.id, commit: p.commit, archived: true, verification: p.current };
  }
  if (!releasable(p)) throw Error('unverified revision');
  const r = authorize(globalPolicy(s.home), s.project(g.project).policy, g.brief);
  if (!sameRights(r, p.rights)) throw Error('policy changed');
  if (p.route === 'research' || p.answered)
    return { id: g.id, archived: true, verification: p.current, answer: p.answer };
  const tree = p.checkout ? g.repo : treePath(s.home, p.key);
  const clean = () => {
    if (p.checkout) {
      // Before 0.6 a direct goal left its commit on its own branch.
      if (p.commit && !p.checkout.before) verifyRef(tree, p.key, p.commit);
      changedSince(g, 'the work was checked');
      return;
    }
    if (inspect(tree, g.repo, p.key, p.commit!, r).changes.length) throw Error('dirty committed worktree');
  };
  clean();
  const v = await verifyChecks(tree, r, p.candidate!.id, scope, new AbortController().signal);
  clean();
  return { id: g.id, commit: p.commit, original: p.current!.id, verification: v };
}
// The task's files must still be what was checked. Other files of the user do not matter.
export function changedSince(g: Goal, when: string) {
  const p = g.p;
  absorb(g.repo, g.base, p.checkout!, p.candidate!.changes);
  const now = inspectCheckout(g.repo, g.base, p.rights, p.checkout!);
  const then = new Map(p.candidate!.changes.map((c) => [c.path, c.oid]));
  const files = now.changes.filter((c) => then.get(c.path) !== c.oid).map((c) => c.path);
  for (const path of then.keys()) if (!now.changes.some((c) => c.path === path)) files.push(path);
  if (files.length) throw Error(files.slice(0, 10).join(', ') + ' changed after ' + when);
}
export function commitGoal(g: Goal, text?: string) {
  const { p, brief } = g;
  const said = text || (typeof brief.commit === 'string' ? brief.commit : brief.objective.split('\n')[0].slice(0, 72));
  return commitTask(g.repo, p.checkout!, p.candidate!.changes, said);
}
// One goal at a time edits a checkout. The holder keeps it only while it is really working.
function holder(s: Store, g: Goal) {
  return s.tx(() => {
    const key = 'editing-' + g.project,
      id = s.meta(key);
    if (id && id !== g.id) {
      const other = s.goal(id);
      if (other.p.delivery || other.state === 'STOPPING' || (other.owner && active.includes(other.state))) return id;
    }
    if (id !== g.id) s.set(key, g.id);
  });
}
// A stopped Goal is reported as stopped only after the native runtime confirms it.
async function stopping(s: Store, g: Goal, owner: string, confirm = settle) {
  let result: Awaited<ReturnType<typeof settle>>;
  try {
    result = await confirm(s, g);
  } catch {
    result = { ended: false, reason: 'native session not readable. Check the panel' };
  }
  s.tx(() => {
    const live = s.goal(g.id);
    if (live.owner !== owner || live.state !== 'STOPPING') return;
    live.owner = null;
    live.pid = null;
    if (!result.ended) {
      live.interval = Math.min(Math.max(1500, live.interval * 2), 60000);
      live.due = Date.now() + live.interval;
      s.save(live, live.reason === result.reason ? undefined : { state: 'STOPPING', reason: result.reason });
      return;
    }
    release(s, live, result.usage, result.unstarted);
  });
}
// Drop a delivery that can no longer run and move on to the state requested earlier.
export function release(s: Store, g: Goal, usage?: unknown, unstarted = false) {
  const d = g.p.delivery!;
  s.db
    .prepare("UPDATE runs SET state=CASE WHEN ? THEN 'REFUSED' WHEN state='RUNNING' THEN 'INTERRUPTED' ELSE state END,ended=coalesce(ended,?),usage=coalesce(usage,?) WHERE id=?")
    .run(unstarted ? 1 : 0, Date.now(), usage ? JSON.stringify(usage) : null, d.attempt);
  // Nothing reached the model, so the call returns to the budget.
  if (unstarted && g.p.calls > 0) g.p.calls--;
  if (d.provider === 'claude')
    try {
      mailbox(s.home).finish(d.key);
    } catch {
      s.record(g, 'maintenance', { action: 'bridge files left for automatic cleanup', id: d.key });
    }
  (g.p.panels ??= {})[g.p.index] = d.session;
  delete g.p.delivery;
  g.effect = null;
  const after = g.p.after ?? { state: 'BLOCKED', reason: 'native turn stopped' };
  delete g.p.after;
  s.save(g, after);
}
export async function run(
  s: Store,
  id: string,
  owner: string,
  invoke = infer,
  verifyChecks = verifyNative,
  confirm = settle,
) {
  const g = s.goal(id);
  if (g.owner !== owner || g.pid) return;
  if (g.state === 'STOPPING') return stopping(s, g, owner, confirm);
  const key = g.p.key;
  let tree = g.p.checkout ? g.repo : treePath(s.home, key);
  let scope = scopeOf(g);
  const p = g.p,
    b = g.brief;
  const root = join(s.home, 'runs');
  const abort = new AbortController();
  let attempt = '';
  function current() {
    const live = s.goal(id);
    if (
      live.owner !== owner ||
      live.rev !== g.rev ||
      !active.includes(live.state) ||
      (live.pid && live.pid !== process.pid)
    )
      throw Error('superseded');
    return live;
  }
  function persist(out?: Outcome) {
    current();
    g.pid = process.pid;
    g.heartbeat = Date.now();
    s.save(g, out);
  }
  const heartbeat = setInterval(() => {
    try {
      s.tx(() => {
        const live = current();
        checkPolicy(s, live);
        live.heartbeat = Date.now();
        s.save(live);
      });
    } catch {
      abort.abort();
    }
  }, 750);
  try {
    s.tx(() => persist());
    mkdirSync(root, { recursive: true });

    const inspectNow = () =>
      p.checkout
        ? inspectCheckout(tree, g.base, p.rights, p.checkout)
        : inspect(tree, g.repo, key, g.base, p.rights);
    const unchanged = () => {
      if (p.checkout) {
        // An answer without new work does not depend on the files any more.
        if (p.stage === 'publish' && (p.route === 'research' || p.answered)) return;
        // The user keeps working in their own repository. Their edits are not the task's.
        const files = absorb(g.repo, g.base, p.checkout, p.candidate!.changes);
        if (files.length) s.record(g, 'user-edits', { files: files.slice(0, 50) });
        p.candidate = inspectNow();
        return;
      }
      if (inspectNow().id !== p.candidate?.id) throw Error('stale worktree, inspect diff and amend');
    };
    const waiting = (reason: string) => {
      g.interval = Math.min(Math.max(4000, g.interval * 2), 60000);
      g.due = Date.now() + g.interval;
      s.tx(() => persist({ state: 'WAITING_SESSION', reason }));
    };
    const busyReason = (other: string) =>
      'goal ' + other + ' is working in this repository. This goal starts by itself when that turn ends';
    while (active.includes(g.state)) {
      current();
      checkPolicy(s, g);
      if (!p.native) throw Error('0.1 goal archived');
      if (p.stage === 'prepare') {
        p.place = b.place === 'worktree' ? 'worktree' : 'checkout';
        if (p.place === 'checkout') {
          const research = p.route === 'research';
          const busy = !research && holder(s, g);
          if (busy) return waiting(busyReason(busy));
          if (!p.checkout) {
            g.base = head(g.repo);
            scope = scopeOf(g);
            p.checkout = checkout(g.repo, g.base, research);
            if (!research) keepCopies(g.repo, join(root, key + '-before'), p.checkout);
          }
          tree = g.repo;
          p.candidate = inspectNow();
        } else {
          setup(s.home, key, g.repo, g.base);
          // A session belongs to one directory. A different workspace starts a new one.
          p.sessions = {};
          delete p.panels;
          p.candidate = inspectNow();
          if (p.candidate.changes.length) throw Error('unexpected changes before dispatch');
        }
        p.stage = 'turn';
        s.tx(() => {
          s.record(g, 'baseline', { base: g.base, candidate: p.candidate!.id });
          persist(next(p));
        });
        continue;
      }
      if (p.checkout && !p.checkout.readOnly && !p.delivery) {
        const busy = holder(s, g);
        if (busy) return waiting(busyReason(busy));
      }
      if (p.resumed && !p.delivery) {
        p.candidate = inspectNow();
        p.resumed = false;
        s.tx(() => {
          s.record(g, 'resume', { candidate: p.candidate!.id, files: p.candidate!.changes.map((c) => c.path) });
          persist();
        });
      }
      if (!p.delivery) unchanged();
      checkEvidence(s, g, scope);
      if (
        p.stage === 'publish' &&
        p.checkout &&
        p.route !== 'research' &&
        !p.answered &&
        p.current &&
        p.current.candidate !== p.candidate!.id
      ) {
        if (p.rights.review && !p.waived) throw Error('files of the task changed after the review. Amend to have them reviewed again');
        if (p.rounds.length >= p.rights.maxRounds) throw Error('files of the task keep changing after the checks');
        p.stage = 'verify';
        s.tx(() => persist(next(p)));
        continue;
      }
      if (p.stage === 'publish') {
        if (!releasable(p)) throw Error('completion evidence missing or inconsistent');
        const changes = p.candidate!.changes;
        // In the user's checkout the work is finished where it is. A commit happens on request.
        if (p.checkout && b.commit && changes.length && !p.declined && !p.commit) {
          const shared = overlap(p.checkout, changes);
          if ((shared.length || p.rights.approval) && !p.approved) {
            s.tx(() =>
              persist({
                state: 'AWAITING_APPROVAL',
                reason: shared.length
                  ? 'commit asked for, but these files already had uncommitted changes before the task: ' +
                    shared.slice(0, 10).join(', ') +
                    '. Approve to commit them together, deny to finish without a commit'
                  : 'approve the commit of ' + changes.length + ' files, deny to finish without a commit',
                approval: 'publish',
              }),
            );
            return;
          }
          changedSince(g, 'the work was checked. Resume to check it again');
          const from = head(g.repo);
          g.effect = 'publish';
          s.tx(() => persist(next(p)));
          try {
            p.commit = commitGoal(g);
          } catch (e) {
            // A refused commit left everything as it was. Only a moved HEAD is uncertain.
            if (head(g.repo) === from) g.effect = null;
            s.tx(() => persist());
            throw e;
          }
        } else if (!p.checkout && p.route !== 'research' && !p.answered && changes.length) {
          if (p.rights.approval && !p.approved) {
            s.tx(() =>
              persist({
                state: 'AWAITING_APPROVAL',
                reason: 'approve verified diff ' + p.current!.id,
                approval: 'publish',
              }),
            );
            return;
          }
          g.effect = 'publish';
          s.tx(() => persist(next(p)));
          checkPolicy(s, g);
          p.commit = publish(s.home, key, g.repo, g.base, p.rights, p.candidate!);
        }
        g.effect = null;
        s.tx(() => {
          if (p.commit)
            s.db
              .prepare("UPDATE runs SET result_commit=? WHERE goal=? AND rev=? AND state='RETURNED'")
              .run(p.commit, id, g.rev);
          persist({
            state: 'COMPLETED',
            reason: (p.route !== 'research' && !p.answered && !changes.length ? 'no files changed. ' : '') + p.current!.summary,
          });
        });
        return;
      }
      if (p.stage === 'verify') {
        g.effect = 'verification';
        s.tx(() => persist(next(p)));
        const v = await verifyChecks(tree, p.rights, p.candidate!.id, scope, abort.signal);
        current();
        checkPolicy(s, g);
        if (p.checkout) {
          g.effect = null;
          s.tx(() => persist());
          try {
            changedSince(g, 'the checks started. Resume to check it again');
          } catch (e) {
            // For example a formatter that runs as a check. The second pass sees the final files.
            if (p.rechecked) throw e;
            p.rechecked = true;
            continue;
          }
        } else unchanged();
        const out = verified(b, p, v);
        g.effect = null;
        s.tx(() => {
          s.record(g, 'verification', v);
          persist(out);
        });
        continue;
      }
      const step = stepOf(p),
        role = step.role,
        provider = step.runtime;
      if (
        !p.delivery &&
        (p.calls + p.rights.plan.length - p.index > p.rights.maxCalls ||
          (p.rounds.length >= p.rights.maxRounds && role !== 'review') ||
          p.reviews >= 2)
      ) {
        s.tx(() => persist({ state: 'EXHAUSTED', reason: 'call, round or review budget exhausted' }));
        return;
      }
      let selected;
      try {
        selected = selection(s, g, step, tree);
      } catch {
        return waiting('native discovery failed. Check the provider version and session metadata');
      }
      if (
        selected &&
        s.db
          .prepare("SELECT 1 FROM goals WHERE id<>? AND json_extract(data,'$.p.delivery.session')=?")
          .get(g.id, selected)
      )
        return waiting('another delivery owns this session. Inspect pending or interrupted goal');
      if (selected === null) {
        // Persist intent before launching VS Code. A crash must never open a second session.
        (p.opening ??= {})[p.index] = true;
        s.tx(() => persist());
        try {
          await (
            await import('./session.ts')
          ).sessions(s, 'new', g.project, undefined, provider, id, undefined, owner);
        } catch (e) {
          return waiting(message(e));
        }
        return waiting('opening new native session');
      }
      if (selected === '')
        return waiting(
          'select ' +
            provider +
            ' session once with session bind ' +
            g.project +
            ' ID --goal ' +
            id +
            ' or session new',
        );
      const isPanel = !!selected;
      const project = { ...s.project(g.project), repo: tree };
      let at = tree;
      if (selected) {
        const other = boundElsewhere(s, selected, g.project);
        if (other) return waiting('this session is bound to project ' + other + '. Choose another session');
        const found = sessionCwd(s, g, provider, selected, tree);
        if (!found) return waiting('session ' + selected + ' is not open in ' + sessionDirs(project, tree).join(' or ') + '. Use session open ' + g.project + ' ' + selected + ' --provider ' + provider);
        at = found;
      }
      p.surface = isPanel ? 'panel' : 'headless';
      const parent = role === 'review' ? undefined : p.sessions[p.index];
      const mode = isPanel ? 'panel' : parent ? (p.fork ? 'fork' : 'resume') : 'new';
      const known = !!(p.sessions[p.index] || p.panels?.[p.index]);
      const input = prompt(
        b,
        p,
        isPanel,
        tree,
        whereabouts(project, at, role === 'implement', known) || (provider === 'claude' && !isPanel && !known ? workflowHint() : ''),
      );
      attempt = p.delivery?.attempt ?? randomId();
      const dir = join(root, attempt);
      if (!p.delivery) mkdirSync(dir);
      const request: Request = {
        tree,
        cwd: at,
        dir,
        step,
        parent,
        mode: mode === 'panel' ? 'resume' : mode,
        prompt: input,
        tools: p.rights.tools,
        web: p.rights.web,
        cap: authorize(globalPolicy(s.home), s.project(g.project).policy, b).maxUsage,
        deadline: g.deadline,
        signal: abort.signal,
        spawned: (pid) => pid && s.set('child-' + id, JSON.stringify({ pid, at: Date.now() })),
      };
      let before: Snapshot | undefined;
      const audit = (snapshot: Snapshot, after = false) => {
        s.tx(() => {
          if (!after) {
            current();
            before = snapshot;
          } else
            s.db.prepare('UPDATE runs SET quota_after=? WHERE id=?').run(JSON.stringify(snapshot), attempt);
          s.record(g, after ? 'postflight' : 'preflight', { role, provider, snapshot, attempt });
          s.set(provider === 'codex' ? 'quota' : 'quotaClaude', JSON.stringify(snapshot));
        });
      };
      let used: Step = step;
      const dispatch = (delivery?: Delivery, actual: Step = step) => {
        used = actual;
        if (before?.state !== 'READY') throw Error('missing preflight');
        unchanged();
        s.tx(() => {
          current();
          checkPolicy(s, g);
          if (delivery) {
            if (Date.now() - before!.at > 60000 || Date.now() >= delivery.expires)
              throw Error('stale preflight or delivery');
            if (selection(s, g, step, tree) !== delivery.session) throw Error('binding changed');
            p.delivery = delivery;
            s.db
              .prepare('UPDATE bindings SET used=? WHERE project=? AND session=?')
              .run(Date.now(), g.project, delivery.session);
          }
          p.calls++;
          g.effect = 'inference';
          s.db
            .prepare(
              `INSERT INTO runs(id,goal,rev,role,provider,started,state,mode,session,parent_session,model,effort,promptChars,quota_before,surface,delivery)
            VALUES(?,?,?,?,?,?,'RUNNING',?,?,?,?,?,?,?,?,?)`,
            )
            .run(
              attempt,
              id,
              g.rev,
              role,
              provider,
              Date.now(),
              mode,
              delivery?.session ?? parent?.id ?? null,
              parent?.id ?? null,
              used.model,
              used.effort,
              input.length + (delivery?.provider === 'claude' ? ('[VMax ' + delivery.key + ']\n').length : 0),
              JSON.stringify(before),
              p.surface!,
              delivery?.key ?? null,
            );
          // A dispatched session cannot be trusted for another delta until the final counters are known.
          delete p.sessions[p.index];
          p.fork = false;
          s.record(g, 'dispatch', { role, attempt, provider, mode, repo: tree, ...(delivery ? { session: delivery.session, cwd: delivery.cwd } : {}) });
          persist(next(p));
        });
      };
      const recordUsage = (result: Turn) => {
        s.db
          .prepare(
            `UPDATE runs SET usage=?,session_usage=?,weighted=?,report=?,items=?,session=coalesce(?,session) WHERE id=?`,
          )
          .run(
            result.usage ? JSON.stringify(result.usage) : null,
            result.total ? JSON.stringify(result.total) : null,
            weighted(used.model, result.usage),
            result.report.slice(0, 24000),
            JSON.stringify(result.items),
            result.session ?? null,
            attempt,
          );
      };
      const result = selected
        ? await panel(s, g, request, selected, attempt, audit, dispatch, recordUsage)
        : await invoke(request, audit, dispatch, recordUsage);
      if ('state' in result) {
        try {
          rmdirSync(dir);
        } catch {
          /* keep provider diagnostics */
        }
        if (result.state === 'WAITING_SESSION') {
          if ('undelivered' in result && result.undelivered && p.delivery) {
            // Nothing reached the model. Return the call to the budget and try again later.
            const d = p.delivery;
            s.db.prepare("UPDATE runs SET state='REFUSED',ended=? WHERE id=?").run(Date.now(), d.attempt);
            if (d.provider === 'claude') mailbox(s.home).finish(d.key);
            delete p.delivery;
            p.calls--;
            g.effect = null;
            p.refused = (p.refused ?? 0) + 1;
            if (p.refused >= 6) {
              attempt = '';
              s.tx(() => persist({ state: 'BLOCKED', reason: 'not accepted 6 times. ' + result.reason }));
              return;
            }
          }
          attempt = '';
          return waiting(result.reason);
        }
        g.due = result.reset ?? 0;
        let out: Outcome = { state: result.state, reason: result.reason };
        if ('unread' in result && result.unread) {
          // A connection problem, not a verdict on the work. Read again with growing pauses.
          p.unread = (p.unread ?? 0) + 1;
          g.due = Date.now() + Math.min(60000 * 2 ** (p.unread - 1), 900000);
          if (p.unread >= 8)
            out = { state: 'BLOCKED', reason: result.reason + '. Run doctor --refresh, then goal resume' };
        }
        s.tx(() => persist(out));
        attempt = '';
        return;
      }
      delete p.unread;
      current();
      checkPolicy(s, g);
      if (result.failure || !result.session || (!isPanel && (!result.total || !result.usage)))
        throw Error(result.failure || 'incomplete result');
      let candidate = inspectNow();
      if (role !== 'implement' && candidate.id !== p.candidate?.id) {
        // In their own checkout the user may have edited meanwhile. The answer still counts.
        // Such files are reported, never counted or committed as the task's work.
        if (!p.checkout) throw Error('read-only step changed files');
        const files = absorb(g.repo, g.base, p.checkout, p.candidate?.changes ?? []);
        s.record(g, 'files-changed', { role, files: files.slice(0, 50) });
        candidate = inspectNow();
      }
      p.candidate = candidate;
      const delivered = p.delivery;
      if (isPanel) {
        (p.panels ??= {})[p.index] = result.session;
        delete p.delivery;
      } else if (role !== 'review') p.sessions[p.index] = { id: result.session, usage: result.total!, step };
      let out = applyTurn(b, p, result.report);
      if (out.state === 'VERIFYING' && candidate.violations && !p.scopeKept)
        // Undoing is safe in a worktree. In the user's checkout such an edit may be their own.
        out = p.checkout
          ? {
              state: 'AWAITING_APPROVAL',
              approval: 'scope',
              reason:
                'files outside the granted scope changed during the task: ' +
                candidate.violations.slice(0, 10).join(', ') +
                '. Approve to keep them, or goal amend to have the agent undo its own edits',
            }
          : outOfScope(b, p, candidate.violations);
      else if (out.state === 'VERIFYING' && !candidate.changes.length && p.returns) out = noChange(p);
      const evidence = join(dir, 'evidence.json');
      const entry = { scope, base: g.base, revision: g.rev, role, mode, ...result, candidate, out };
      // A crash can occur after the evidence file was flushed but before SQLite commits.
      try {
        writeFileSync(evidence, JSON.stringify(entry, null, 2), { flag: 'wx', flush: true });
      } catch (e) {
        if (
          !delivered ||
          (e as NodeJS.ErrnoException).code !== 'EEXIST' ||
          hash(JSON.parse(readFileSync(evidence, 'utf8'))) !== hash(entry)
        )
          throw e;
      }
      g.effect = null;
      s.tx(() => {
        s.db
          .prepare("UPDATE runs SET state='RETURNED',ended=?,evidence=?,digest=? WHERE id=?")
          .run(Date.now(), evidence, hash(entry), attempt);
        s.record(g, 'result', { role, attempt, evidence, digest: hash(entry), candidate: candidate.id });
        persist(out);
      });
      attempt = '';
      if (delivered?.provider === 'claude') {
        try {
          mailbox(s.home).finish(delivered.key);
        } catch {
          s.record(g, 'maintenance', { action: 'manual bridge cleanup', id: delivered.key });
        }
      }
    }
  } catch (e) {
    s.tx(() => {
      const live = s.goal(id);
      if (
        live.owner !== owner ||
        live.rev !== g.rev ||
        (live.pid && live.pid !== process.pid) ||
        !active.includes(live.state)
      )
        return;
      const reason = live.effect === 'publish' ? 'uncertain commit, inspect branch and amend' : message(e);
      live.effect = null;
      const out: Outcome =
        Date.now() >= live.deadline
          ? { state: 'EXHAUSTED', reason: 'wall budget exhausted' }
          : { state: 'BLOCKED', reason };
      if (live.p.delivery) {
        live.p.after = out;
        s.save(live, { state: 'STOPPING', reason: 'stopping the native turn. ' + out.reason });
      } else s.save(live, out);
    });
  } finally {
    clearInterval(heartbeat);
    s.tx(() => {
      const live = s.goal(id);
      if (live.owner === owner) s.set('child-' + id, '');
      if (attempt && live.owner === owner)
        s.db
          .prepare("UPDATE runs SET state='INTERRUPTED',ended=? WHERE id=? AND state='RUNNING'")
          .run(Date.now(), attempt);
      if (live.owner === owner && (!live.pid || live.pid === process.pid)) {
        live.pid = null;
        live.owner = null;
        live.effect = null;
        s.save(live);
      }
    });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await run(new Store(), process.argv[2], process.argv[3]);
