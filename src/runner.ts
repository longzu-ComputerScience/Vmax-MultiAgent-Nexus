import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ZodError } from 'zod';
import { infer, type Snapshot } from './adapters.ts';
import { active, randomId, Store, type Goal } from './store.ts';
import { authorize, checkedPath, chooseProvider, globalPolicy, hash, redact } from './policy.ts';
import { applyTurn, next, prompt, releasable, type Outcome } from './workflow.ts';
import { assertSnapshot, fetchSources, publish, setup, treePath } from './workspace.ts';
import { verify } from './verify.ts';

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
  if (project.repo !== g.repo || hash(rights) !== hash(g.p.rights))
    throw Error('policy changed, amend required');
  if (Date.now() >= g.deadline) throw Error('wall budget exhausted');
  if (g.p.fetchedAt && g.brief.sources.length && Date.now() - g.p.fetchedAt > 30 * 60000)
    throw Error('sources stale, amend to refresh evidence');
}
function checkEvidence(s: Store, g: Goal, scope: string) {
  const rows = s.db
    .prepare("SELECT id,digest FROM runs WHERE goal=? AND rev=? AND state='RETURNED'")
    .all(g.id, g.rev);
  for (const r of rows) {
    try {
      const path = checkedPath(s.home, 'runs/' + r.id + '/evidence.json');
      const entry = JSON.parse(readFileSync(path, 'utf8'));
      if (entry.scope === scope && hash(entry) === r.digest) continue;
    } catch {
      // A missing or unreadable record invalidates this revision as well.
    }
    throw Error('stale or corrupted evidence ' + r.id);
  }
}
function scopeOf(g: Goal) {
  return hash([g.id + '-v' + g.rev, g.brief, g.base, g.p.rights.digest]);
}
export async function reverify(s: Store, g: Goal) {
  if (g.state !== 'COMPLETED' || !releasable(g.p)) throw Error('completed revision required');
  const scope = scopeOf(g);
  checkEvidence(s, g, scope);
  if (g.p.route === 'research') {
    const { plan, sources, files } = g.p;
    if (hash({ scope, plan, sources, files }) !== g.p.current!.id) throw Error('changed citation evidence');
    return { id: g.id, archived: true, verification: g.p.current };
  }
  const tree = treePath(s.home, g.id + '-v' + g.rev);
  assertSnapshot(tree, g.p.commit!, g.p.files, g.brief);
  const v = await verify(g.p.files, g.brief.checks, scope);
  return { id: g.id, commit: g.p.commit, original: g.p.current!.id, verification: v };
}
export async function run(s: Store, id: string, owner: string, invoke = infer) {
  const g = s.goal(id);
  if (g.owner !== owner || g.pid) return;
  const key = id + '-v' + g.rev;
  const scope = scopeOf(g);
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
    while (active.includes(g.state)) {
      checkPolicy(s, g);
      current();
      if (p.stage === 'prepare') {
        s.tx(() => persist(next(p)));
        p.original = setup(s.home, key, g.repo, g.base, b);
        p.files = p.original;
        p.sources = await fetchSources(b.sources, abort.signal);
        p.fetchedAt = Date.now();
        if (b.checks.length) p.current = p.baseline = await verify(p.files, b.checks, scope);
        p.stage = p.route === 'execute' ? 'B' : 'A';
        s.tx(() => {
          s.record(g, 'baseline', { base: g.base, verification: p.baseline, sources: hash(p.sources) });
          persist(next(p));
        });
        continue;
      }
      assertSnapshot(treePath(s.home, key), g.base, p.original, b);
      checkEvidence(s, g, scope);
      if (p.stage === 'publish') {
        if (!releasable(p)) throw Error('completion evidence missing or inconsistent');
        if (p.route !== 'research') {
          g.effect = 'publish';
          s.tx(() => persist(next(p)));
          checkPolicy(s, g);
          p.commit = publish(s.home, key, g.base, b, p.original, p.files);
        }
        g.effect = null;
        s.tx(() => persist({ state: 'COMPLETED', reason: p.current!.summary }));
        return;
      }
      const reviews = s.db
        .prepare("SELECT count(*) AS n FROM runs WHERE goal=? AND rev=? AND role='review'")
        .get(id, g.rev)!;
      const reserved = p.rights.review && p.stage !== 'review' ? 1 : 0;
      if (Number(reviews.n) >= 2) {
        s.tx(() => persist({ state: 'EXHAUSTED', reason: 'two independent review attempts used' }));
        return;
      }
      if (
        p.calls + reserved >= p.rights.maxCalls ||
        (p.rounds.length >= p.rights.maxRounds && p.stage !== 'review')
      ) {
        s.tx(() => persist({ state: 'EXHAUSTED', reason: 'call or round budget exhausted' }));
        return;
      }
      const role = p.stage;
      const provider = chooseProvider(p.rights, b, role);
      const input = prompt(b, p, role);
      attempt = randomId();
      const dir = join(root, attempt);
      mkdirSync(dir);
      const result = await invoke(
        dir,
        role,
        input,
        p.rights.maxUsage,
        abort.signal,
        (snapshot: Snapshot) => {
          s.tx(() => {
            current();
            s.record(g, 'preflight', { role, provider, snapshot });
            s.set('quota', JSON.stringify(snapshot));
          });
        },
        () => {
          s.tx(() => {
            current();
            checkPolicy(s, g);
            p.calls++;
            g.effect = 'inference';
            s.db
              .prepare('INSERT INTO runs(id,goal,rev,role,provider,started,state) VALUES(?,?,?,?,?,?,?)')
              .run(attempt, id, g.rev, role, provider, Date.now(), 'RUNNING');
            s.record(g, 'dispatch', { role, attempt, provider, preferred: b.prefer[role] });
            persist(next(p));
          });
        },
      );
      if ('state' in result) {
        g.due = result.reset ?? 0;
        g.effect = null;
        s.tx(() => {
          s.db.prepare('UPDATE runs SET state=?,ended=? WHERE id=?').run(result.state, Date.now(), attempt);
          persist({ state: result.state, reason: result.reason });
        });
        attempt = '';
        return;
      }
      current();
      checkPolicy(s, g);
      s.db
        .prepare('UPDATE runs SET session=?,usage=?,promptChars=? WHERE id=?')
        .run(result.session, JSON.stringify(result.usage), result.promptChars, attempt);
      if (role === 'B')
        s.tx(() => persist({ state: 'VERIFYING', reason: 'checking independent candidates' }));
      const out = await applyTurn(b, p, role, result.output, scope);
      checkPolicy(s, g);
      const evidence = join(dir, 'evidence.json');
      const entry = {
        scope,
        base: g.base,
        revision: g.rev,
        role,
        ...result,
        verification: p.current,
        baseline: p.baseline,
        sources: role === 'A' ? p.sources : undefined,
        trials: role === 'B' ? p.experiments.filter((e) => e.round === p.rounds.length) : undefined,
        out,
      };
      writeFileSync(evidence, JSON.stringify(entry, null, 2), { flag: 'wx', flush: true });
      g.effect = null;
      s.tx(() => {
        s.db
          .prepare(
            "UPDATE runs SET state='RETURNED',ended=?,session=?,usage=?,promptChars=?,evidence=?,digest=? WHERE id=?",
          )
          .run(
            Date.now(),
            result.session,
            JSON.stringify(result.usage),
            result.promptChars,
            evidence,
            hash(entry),
            attempt,
          );
        s.record(g, 'result', { role, attempt, evidence, digest: hash(entry), verification: p.current?.id });
        persist(out);
      });
      attempt = '';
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
      s.save(live, out);
    });
  } finally {
    clearInterval(heartbeat);
    s.tx(() => {
      const live = s.goal(id);
      if (attempt)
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
