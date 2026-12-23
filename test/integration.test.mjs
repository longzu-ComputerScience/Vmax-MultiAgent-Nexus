import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, symlinkSync, mkdirSync, linkSync, unlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fixture, direct, claim, drive, fake, check, research } from './fixture.mjs';
import { tick } from '../dist/daemon.js';
import { sandbox, verifyNative } from '../dist/checks.js';
import { reverify } from '../dist/runner.js';
import { checkedPath, safePath, hash, writable } from '../dist/policy.js';
import { parseReport, work } from '../dist/workflow.js';
import { accept, cleanTree, treePath } from '../dist/workspace.js';

const trials = (s) => s.db.prepare('select * from runs order by started').all();
const roles = (s) => trials(s).map((r) => r.role);
test('direct workflow commits only to isolated goal branch, with verifiable evidence and duplicate detection', async () => {
  const { s, submit, git, repo } = fixture();
  const before = git('status', '--short'),
    base = git('rev-parse', 'HEAD');
  const id = submit(direct, 'first');
  assert.equal(submit(direct, 'first'), id);
  assert.throws(() => submit({ ...direct, objective: 'changed' }, 'first'), /conflict/);
  await drive(s, () => claim());
  const g = s.goal(id);
  assert.equal(g.state, 'COMPLETED', g.reason);
  assert.deepEqual(roles(s), ['implement']);
  assert.equal(git('status', '--short'), before);
  assert.equal(git('rev-parse', 'HEAD'), base);
  assert.equal(readFileSync(join(repo, 'answer.txt'), 'utf8'), 'baseline');
  assert.equal(git('show', g.p.commit + ':answer.txt'), 'verified');
  assert.equal(git('show', g.p.commit + ':example.txt'), 'public reference text');
  const r = trials(s)[0];
  assert.equal(hash(JSON.parse(readFileSync(r.evidence))), r.digest);
  assert.equal((await reverify(s, g, check)).verification.passed, true);
  writeFileSync(join(treePath(s.home, id + '-v1'), 'answer.txt'), 'changed after completion');
  await assert.rejects(reverify(s, g), /dirty/);
});
test('false success receives bounded fixes then stagnates with no commit', async () => {
  const { s, submit } = fixture();
  const id = submit();
  await drive(s, () => claim('wrong'));
  assert.equal(s.goal(id).state, 'STAGNATED', s.goal(id).reason);
  assert.equal(s.goal(id).p.commit, undefined);
  assert.deepEqual(roles(s), ['implement', 'implement']);
});
test('10 virtual minutes waiting for external checkpoint create zero runs, terminal status cannot reverse', async () => {
  const { s, submit } = fixture();
  const id = submit({ ...direct, job: { id: 'train1', timeoutSeconds: 900 } });
  const now = Date.now();
  for (let t = 0; t <= 600; t++) tick(s, () => assert.fail('waiting must not start runners'), now + t * 1000);
  assert.equal(s.goal(id).state, 'WAITING_EXTERNAL', s.goal(id).reason);
  assert.deepEqual(roles(s), []);
  s.checkpoint(id, 1, 'train1', 'COMPLETE', 'accuracy ready');
  assert.throws(() => s.checkpoint(id, 1, 'train1', 'RUNNING', 'restart'));
  await drive(s, (_, input) => {
    assert.match(input, /accuracy ready/);
    return claim();
  });
  assert.equal(s.goal(id).state, 'COMPLETED', s.goal(id).reason);
});
test('approval binds to local commit and revision, single consumption', async () => {
  const { s, submit } = fixture();
  const id = submit({ ...direct, policy: { approval: true } });
  await drive(s, () => claim());
  assert.equal(s.goal(id).state, 'AWAITING_APPROVAL', s.goal(id).reason);
  const approval = s.db.prepare('SELECT id FROM approvals').get().id;
  s.resolve(approval, true, 'approved locally');
  assert.throws(() => s.resolve(approval, true, ''));
  await drive(s, () => assert.fail('no new run'));
  assert.equal(s.goal(id).state, 'COMPLETED', s.goal(id).reason);
});
test('amend invalidates pending approval and sessions, pause/resume uses new brief', async () => {
  const { s, submit } = fixture();
  const id = submit({ ...direct, policy: { approval: true } });
  await drive(s, () => claim());
  const approval = s.db.prepare('SELECT id FROM approvals').get().id;
  s.control(id, 'amend', '', { ...direct, objective: 'new objective' });
  assert.throws(() => s.resolve(approval, true, ''));
  s.control(id, 'pause');
  tick(s, () => assert.fail('paused'));
  s.control(id, 'resume');
  await drive(s, (_, input) => {
    assert.match(input, /new objective/);
    assert.doesNotMatch(input, /Replace answer/);
    return claim();
  });
  assert.equal(s.goal(id).rev, 2);
  assert.equal(s.goal(id).state, 'COMPLETED', s.goal(id).reason);
  assert.equal(new Set(trials(s).map((r) => r.session)).size, 2);
});
test('changed global policy invalidates work before review', async () => {
  const { s, submit } = fixture();
  const id = submit({ ...direct, risk: 'complex' });
  await drive(s, () => {
    writeFileSync(join(s.home, 'policy.json'), '{"maxCalls":1}');
    return claim();
  });
  assert.equal(s.goal(id).state, 'BLOCKED', s.goal(id).reason);
  assert.deepEqual(roles(s), ['implement']);
});

test('tampered evidence invalidates pending publication after approval', async () => {
  const { s, submit } = fixture();
  const id = submit({ ...direct, policy: { approval: true } });
  await drive(s, () => claim());
  writeFileSync(trials(s)[0].evidence, '{}');
  s.resolve(s.db.prepare('SELECT id FROM approvals').get().id, true, '');
  await drive(s, () => assert.fail('no automatic retry'));
  assert.equal(s.goal(id).state, 'BLOCKED', s.goal(id).reason);
  assert.match(s.goal(id).reason, /corrupted evidence/);
});
test('a missing status line never discards finished work, a reviewer verdict is never guessed', async () => {
  const { s, submit } = fixture();
  const done = submit();
  await drive(s, () => ({ ...claim(), raw: 'Changed answer.txt. Submit to kaggle next.' }));
  assert.equal(s.goal(done).state, 'COMPLETED', s.goal(done).reason);
  const id = submit({ ...direct, review: true });
  await drive(s, (role) => (role === 'review' ? { raw: 'Looks fine overall.' } : claim()));
  assert.equal(s.goal(id).state, 'AWAITING_APPROVAL', s.goal(id).reason);
  assert.equal(s.goal(id).p.commit, undefined);
  assert.equal(parseReport('**VMAX: done**', 'implement').status, 'done');
  assert.equal(parseReport('text\n`VMAX: blocked`', 'research').status, 'blocked');
  assert.throws(() => parseReport('no\nVMAX: reject', 'implement'), /reviewer/);
});
test('stale working tree is blocked before resume; changed revision gets clean context', async () => {
  const { s, submit } = fixture();
  const id = submit();
  await drive(s, null, async () => ({ state: 'WAITING_QUOTA', reason: 'limit', reset: Date.now() + 10000 }));
  writeFileSync(join(treePath(s.home, id + '-v1'), 'answer.txt'), 'outside edit');
  s.control(id, 'resume');
  await drive(s, () => assert.fail('stale input'));
  assert.equal(s.goal(id).state, 'BLOCKED', s.goal(id).reason);
  assert.equal(trials(s).length, 0);
  assert.match(s.goal(id).reason, /stale worktree/);
});
test('approval denial cancels; outdated decision cannot release another goal', async () => {
  const { s, submit } = fixture();
  const id = submit({ ...direct, policy: { approval: true } });
  await drive(s, () => claim());
  const approval = s.db.prepare('SELECT id FROM approvals').get().id;
  s.resolve(approval, false, 'declined');
  assert.equal(s.goal(id).state, 'CANCELLED', s.goal(id).reason);
  assert.throws(() => s.resolve(approval, true, ''));
});
test('failed or expired external job blocks before any inference', () => {
  const { s, submit } = fixture();
  const a = submit({ ...direct, job: { id: 'a', timeoutSeconds: 1 } });
  const b = submit({ ...direct, job: { id: 'b', timeoutSeconds: 15 } });
  s.checkpoint(b, 1, 'b', 'FAILED', 'job failed');
  tick(s, () => assert.fail('unexpected worker'), Date.now() + 2000);
  assert.equal(s.goal(a).state, 'BLOCKED', s.goal(a).reason);
  assert.equal(s.goal(b).state, 'BLOCKED', s.goal(b).reason);
  assert.deepEqual(roles(s), []);
});

test('default single session, status only, measured repair and no replay of the objective', async () => {
  const { s, submit } = fixture();
  const id = submit();
  await drive(s, (_role, input, _signal, r) => {
    if (r.mode === 'new') return claim('wrong');
    assert.equal(r.mode, 'resume');
    assert.ok(input.length < 2000 && !input.includes(direct.objective));
    assert.match(input, /expected verified/);
    return { ...claim(), report: 'no blockers, waiting for Hub verification' };
  });
  assert.equal(s.goal(id).state, 'COMPLETED', s.goal(id).reason);
  const [a, b] = trials(s);
  assert.equal(a.session, b.session);
  assert.equal(
    JSON.parse(b.session_usage).input_tokens,
    JSON.parse(a.usage).input_tokens + JSON.parse(b.usage).input_tokens,
  );
});
test('needs_user clarification is a one-use approval, amendment resumes compatible work only', async () => {
  const { s, submit } = fixture();
  const id = submit();
  await drive(s, () => ({ status: 'needs_user', report: 'which value?' }));
  assert.equal(s.goal(id).state, 'AWAITING_APPROVAL', s.goal(id).reason);
  const key = s.db.prepare('SELECT id FROM approvals').get().id;
  assert.throws(() => s.resolve(key, true, ''), /note/);
  s.resolve(key, true, 'use verified');
  await drive(s, (_, input) => {
    assert.match(input, /use verified/);
    return { status: 'blocked', report: 'external input' };
  });
  assert.equal(s.goal(id).state, 'BLOCKED', s.goal(id).reason);
  s.control(id, 'amend', 'continue');
  await drive(s, () => claim());
  assert.equal(s.goal(id).state, 'COMPLETED', s.goal(id).reason);
  assert.deepEqual(
    trials(s).map((r) => r.mode),
    ['new', 'resume', 'resume'],
  );
});
test('research stays read-only, web sources can be found without copying a page into the prompt', async () => {
  const { s, submit } = fixture();
  const id = submit(research);
  await drive(s, () => ({ status: 'done', report: 'See example.txt:1' }));
  assert.equal(s.goal(id).state, 'COMPLETED', s.goal(id).reason);
  assert.equal(s.goal(id).p.commit, undefined);
  assert.deepEqual(roles(s), ['research']);
  assert.ok((await reverify(s, s.goal(id))).archived);
});
test('A/B across providers, first rejection routes back to B then new independent review', async () => {
  const { s, submit } = fixture();
  const id = submit({
    ...direct,
    acceptance: { ...direct.acceptance, criteria: 'exact-match rule' },
    steps: [{ role: 'research', runtime: 'claude' }, { role: 'implement' }, { role: 'review' }],
  });
  await drive(s, (role, input) => {
    assert.match(input, /exact-match rule|unchecked edge/);
    if (role === 'research') return { status: 'done', report: 'example.txt:1 constraints, open question' };
    if (role === 'review') return { status: 'reject', report: 'unchecked edge case' };
    assert.match(input, /constraints|unchecked edge/);
    return claim();
  });
  assert.equal(s.goal(id).state, 'STAGNATED', s.goal(id).reason);
  assert.deepEqual(roles(s), ['research', 'implement', 'review', 'implement', 'review']);
  assert.equal(trials(s)[0].provider, 'claude');
  assert.notEqual(trials(s)[2].session, trials(s)[4].session);
  assert.equal(s.goal(id).p.commit, undefined);
});
test('required review pauses for quota and requires fresh preflight, reserved call budget stops early', async () => {
  const { s, submit } = fixture();
  const a = submit({ ...direct, review: true, policy: { maxCalls: 1 } });
  await drive(s, () => assert.fail('no budget'));
  assert.equal(s.goal(a).state, 'EXHAUSTED', s.goal(a).reason);
  const id = submit({ ...direct, review: true });
  const run = fake(() => claim());
  await drive(s, null, async (r, ...args) => {
    if (r.step.role !== 'review') return run(r, ...args);
    const wait = {
      state: 'WAITING_QUOTA',
      reset: Date.now() + 60000,
      reason: 'at threshold',
      at: Date.now(),
    };
    args[0](wait);
    return wait;
  });
  assert.equal(s.goal(id).state, 'WAITING_QUOTA', s.goal(id).reason);
  s.control(id, 'resume');
  await drive(s, (role) => {
    assert.equal(role, 'review');
    return { status: 'done', report: 'checked diff and intent' };
  });
  assert.equal(s.goal(id).state, 'COMPLETED', s.goal(id).reason);
  assert.equal(s.db.prepare("SELECT count(*) AS n FROM events WHERE kind='preflight'").get().n, 3);
});
test('iterate resets strategy once on repeated failed measurements then stops', async () => {
  const { s, submit } = fixture();
  const id = submit({ ...direct, route: 'iterate' });
  await drive(s, (role) =>
    role === 'research' ? { status: 'done', report: 'try a different approach' } : claim('wrong'),
  );
  assert.equal(s.goal(id).state, 'STAGNATED', s.goal(id).reason);
  assert.deepEqual(roles(s), ['research', 'implement', 'implement', 'research', 'implement', 'implement']);
  assert.equal(s.goal(id).p.commit, undefined);
});
test('register commands in project only, reject old checks, paths, links and unauthorized provider settings', () => {
  const { submit, home } = fixture();
  for (const path of ['../file', 'c:/outside', 'x\\..\\y', 'NUL.txt', '.git/config', 'x/../a', 'a:b', 'a/.GIT/b', 'x. '])
    assert.throws(() => safePath(path), path);
  for (const path of ['app/[id]/(group)/page.tsx', '.env.example', 'báo cáo/dữ liệu.csv', '@types/a+b.ts'])
    assert.equal(safePath(path), path);
  const rights = (write) => ({ write: [['**'], write], protected: ['locked'] });
  for (const path of ['.env', 'a/.env.local', 'auth.json', 'private.pem', '.npmrc', '.claude/settings.json', 'node_modules/a.js'])
    assert.throws(() => writable(path, rights(['**', path])), /protected/, path);
  for (const path of ['tests/a.mjs', 'package.json', 'src/a.test.ts', '.gitignore', 'vite.config.ts', 'AGENTS.md']) {
    assert.throws(() => writable(path, rights(['**'])), /protected/, path);
    writable(path, rights(['**', path]));
  }
  writable('src/x.test.ts', rights(['**/*.test.*']));
  writable('app/[id]/page.tsx', rights(['app/[id]/**']));
  assert.throws(() => writable('app/i/page.tsx', rights(['app/[id]/page.tsx'])));
  assert.throws(() => writable('locked/a.ts', rights(['**'])));
  assert.throws(() => submit({ ...direct, checks: [] }), /acceptance.commands/);
  assert.throws(() => submit({ ...direct, acceptance: { commands: ['python -c evil'] } }));
  assert.throws(() => submit({ ...direct, acceptance: { commands: ['unregistered'] } }), /unregistered/);
  assert.throws(() => submit({ ...direct, policy: { checks: {} } }));
  assert.throws(() => submit({ ...direct, files: ['tests/answer.txt'] }));
  assert.throws(() => submit({ ...direct, runtime: 'claude', model: 'claude-fable-5' }));
  assert.throws(() => submit({ ...direct, runtime: 'claude', policy: { providers: ['codex'] } }));
  const target = join(home, 'testdir');
  mkdirSync(target);
  symlinkSync(target, join(home, 'alias'), 'junction');
  assert.throws(() => checkedPath(home, 'alias/test'), /link/);
});
test('protected, staged, ignored, linked and injected files cannot reach publication', async () => {
  const { s, submit, repo } = fixture();
  const git = (tree, ...args) =>
    execFileSync('git', ['-c', 'core.hooksPath=NUL', ...args], { cwd: tree, stdio: 'pipe' });
  for (const action of [
    (tree) => writeFileSync(join(tree, 'example.txt'), 'replaced'),
    (tree) => {
      writeFileSync(join(tree, 'answer.txt'), 'staged');
      git(tree, 'add', 'answer.txt');
    },
    (tree) => {
      git(tree, 'update-index', '--skip-worktree', 'example.txt');
      writeFileSync(join(tree, 'example.txt'), 'changed');
    },
    (tree) => {
      writeFileSync(join(tree, '.gitignore'), 'hidden');
      writeFileSync(join(tree, 'hidden'), 'shadow');
    },
    (tree) => symlinkSync(repo, join(tree, 'link'), 'junction'),
    (tree) => linkSync(join(repo, 'answer.txt'), join(tree, 'alias.txt')),
    (tree) => writeFileSync(join(tree, '.git'), 'gitdir: ../untrusted', { flag: 'r+' }),
  ]) {
    const id = submit();
    await drive(s, (_role, _p, _signal, r) => {
      action(r.tree);
      return claim();
    });
    assert.ok(['BLOCKED', 'STAGNATED'].includes(s.goal(id).state), s.goal(id).reason);
    assert.equal(s.goal(id).p.commit, undefined);
    assert.ok(trials(s).at(-1).usage, String(action) + ' ' + s.goal(id).reason);
  }
});
test('an out-of-scope edit is undone in the same session, ignored build output is not a change', async () => {
  const { s, submit, repo, git } = fixture();
  writeFileSync(join(repo, '.gitignore'), '.next/\n');
  git('add', '-A');
  git('commit', '-qm', 'ignore');
  const id = submit();
  let turns = 0;
  await drive(s, (_role, input, _signal, r) => {
    mkdirSync(join(r.tree, '.next'), { recursive: true });
    writeFileSync(join(r.tree, '.next', 'build.js'), 'output');
    if (!turns++) writeFileSync(join(r.tree, 'package.json'), '{}');
    else {
      assert.match(input, /outside your scope: package\.json/);
      unlinkSync(join(r.tree, 'package.json'));
    }
    return claim();
  });
  const g = s.goal(id);
  assert.equal(g.state, 'COMPLETED', g.reason);
  assert.deepEqual(g.p.candidate.ignored, ['.next/']);
  assert.equal(git('show', '--name-only', '--format=', g.p.commit), 'answer.txt');
});
test('source that mentions passwords and tokens publishes, a real credential does not', async () => {
  for (const [text, state] of [
    ['const password: string = req.body.password; const token = issue(user);', 'COMPLETED'],
    ['key = "sk-' + 'a1B2'.repeat(8) + '"', 'STAGNATED'],
  ]) {
    const { s, submit } = fixture();
    const id = submit();
    await drive(s, () => claim(text), undefined, (...args) => verifyNative(...args, async () => ({ exit: 0, stdout: '', stderr: '' })));
    assert.equal(s.goal(id).state, state, s.goal(id).reason);
  }
});
test('CRLF working copies are clean, commits keep the repository line endings', async () => {
  const { s, repo, git, submit } = fixture();
  writeFileSync(join(repo, 'example.txt'), 'one\ntwo\n');
  git('add', '-A');
  git('commit', '-qm', 'lf');
  s.access('scratch', { checkout: true });
  writeFileSync(join(repo, 'example.txt'), 'one\r\ntwo\r\n');
  const id = submit({ ...direct, place: 'checkout' });
  await drive(s, () => claim('verified'));
  const g = s.goal(id);
  assert.equal(g.p.place, 'checkout');
  assert.equal(g.state, 'COMPLETED', g.reason);
  assert.deepEqual(g.p.candidate.changes.map((c) => c.path), ['answer.txt']);
  assert.equal(readFileSync(join(repo, 'example.txt'), 'utf8'), 'one\r\ntwo\r\n');
});
test('accept fast-forwards only a clean matching checkout, follow-up continues the same session and branch', async () => {
  const { s, repo, git, submit } = fixture();
  git('checkout', '--', 'example.txt');
  const id = submit({ ...direct, files: ['answer.txt', 'double.js'] });
  await drive(s, () => claim());
  const first = s.goal(id);
  assert.equal(readFileSync(join(repo, 'answer.txt'), 'utf8'), 'baseline');
  writeFileSync(join(repo, 'answer.txt'), 'mine');
  assert.throws(() => accept(s.home, first.p.key, repo, first.p.commit), /local edits in answer/);
  assert.equal(readFileSync(join(repo, 'answer.txt'), 'utf8'), 'mine');
  git('checkout', '--', 'answer.txt');
  writeFileSync(join(repo, 'example.txt'), 'unrelated user edit');
  accept(s.home, first.p.key, repo, first.p.commit);
  assert.equal(git('rev-parse', 'HEAD'), first.p.commit);
  assert.equal(readFileSync(join(repo, 'answer.txt'), 'utf8'), 'verified');
  assert.equal(git('status', '--porcelain'), 'M example.txt');
  s.control(id, 'amend', 'add a note file');
  await drive(
    s,
    (_role, input, _signal, r) => {
      assert.equal(r.mode, 'resume');
      assert.match(input, /Amendment: add a note file/);
      assert.doesNotMatch(input, /Replace answer/);
      writeFileSync(join(r.tree, 'double.js'), 'x => 2 * x');
      return { status: 'done', report: 'added' };
    },
  );
  const second = s.goal(id);
  assert.equal(second.state, 'COMPLETED', second.reason);
  assert.equal(git('rev-parse', second.p.commit + '^'), first.p.commit);
  assert.equal(trials(s)[0].session, trials(s)[1].session);
  assert.equal(accept(s.home, second.p.key, repo, second.p.commit).changed, true);
  assert.ok(cleanTree(s.home, second.p.key, repo, second.p.commit, second.p.rights));
  // A removed worktree comes back from the goal branch.
  s.control(id, 'amend', 'again');
  await drive(s, () => claim('verified'));
  assert.notEqual(s.goal(id).state, 'COMPLETED');
  writeFileSync(join(repo, 'answer.txt'), 'x');
  git('commit', '-qam', 'user moved on');
  assert.throws(() => accept(s.home, first.p.key, repo, second.p.commit), /moved|local/);
});
test('sandbox failure blocks with no fallback and no host side effects', async () => {
  const { s, submit, root } = fixture();
  const canary = join(root, 'canary.txt');
  const id = submit();
  await drive(
    s,
    () => claim(),
    undefined,
    async (tree) =>
      sandbox(
        tree,
        ['node', '-e', 'require("fs").writeFileSync(' + JSON.stringify(canary) + ',"oops")'],
        [],
        1000,
        new AbortController().signal,
        join(root, 'missing-sandbox.exe'),
      ),
  );
  assert.equal(s.goal(id).state, 'BLOCKED', s.goal(id).reason);
  assert.match(s.goal(id).reason, /sandbox failed/);
  assert.equal(existsSync(canary), false);
});
test('lost dispatch with partial edits is never replayed, an explicit resume continues from the files', async () => {
  const { s, submit, git } = fixture();
  const id = submit();
  await drive(s, null, async (r, audit, dispatch) => {
    audit({ state: 'READY', at: Date.now(), reason: 'test' });
    dispatch();
    writeFileSync(join(r.tree, 'answer.txt'), 'partial');
    const g = s.goal(id);
    g.pid = 0;
    g.owner = 'crashed';
    g.heartbeat = 1;
    s.save(g);
    throw Error('runner crashed');
  });
  tick(s, () => assert.fail('no replay'));
  assert.equal(s.goal(id).state, 'BLOCKED', s.goal(id).reason);
  assert.equal(s.goal(id).p.commit, undefined);
  assert.equal(git('rev-parse', 'vmax/' + id + '-v1'), s.goal(id).base);
  s.control(id, 'resume');
  await drive(s, (_role, input, _signal, r) => {
    assert.match(input, /interrupted[\s\S]*partial work/);
    assert.equal(readFileSync(join(r.tree, 'answer.txt'), 'utf8'), 'partial');
    return claim();
  });
  assert.equal(s.goal(id).state, 'COMPLETED', s.goal(id).reason);
});
test('verification or approval cannot replace the inspected file', async () => {
  const { s, submit } = fixture();
  const id = submit();
  await drive(
    s,
    () => claim(),
    undefined,
    async (...args) => {
      const result = await check(...args);
      writeFileSync(join(args[0], 'answer.txt'), 'different');
      return result;
    },
  );
  assert.equal(s.goal(id).state, 'BLOCKED', s.goal(id).reason);
  assert.equal(s.goal(id).p.commit, undefined);
});
test('failed inference keeps known counters and never invents tokens when the provider omits usage', async () => {
  const { s, submit } = fixture();
  for (const missing of [false, true]) {
    const id = submit();
    await drive(s, null, async (r, audit, dispatch, record) => {
      audit({ state: 'READY', at: Date.now(), reason: 'simulation' });
      dispatch();
      const usage = missing ? null : { input_tokens: 10, cached_input_tokens: 0, output_tokens: 2 };
      const result = {
        report: 'invalid response',
        failure: 'provider error',
        items: {},
        total: usage,
        usage,
      };
      record(result);
      return result;
    });
    assert.equal(s.goal(id).state, 'BLOCKED', s.goal(id).reason);
    const row = trials(s).at(-1);
    assert.equal(row.weighted, missing ? null : 20);
    assert.equal(row.usage === null, missing);
  }
});
const unread = () => ({ state: 'WAITING_QUOTA', unread: true, reset: Date.now() + 60000, reason: 'codex account and quota could not be read', at: Date.now() });
test('a provider that cannot be reached keeps finished work, waits longer each time and can be read again', async () => {
  const { s, submit } = fixture();
  const id = submit({ ...direct, review: true });
  const run = fake(() => claim());
  const down = async (r, ...args) => {
    if (r.step.role !== 'review') return run(r, ...args);
    const wait = unread();
    args[0](wait);
    return wait;
  };
  await drive(s, null, down);
  const first = s.goal(id);
  assert.equal(first.state, 'WAITING_QUOTA');
  assert.deepEqual(work(first.p), { implemented: true, checks: 'passed', review: 'pending' });
  assert.ok(first.due > Date.now() + 50000);
  assert.equal(s.db.prepare('SELECT count(*) AS n FROM runs').get().n, 1, 'no inference while unreadable');
  for (let i = 0; i < 7; i++) {
    const g = s.goal(id);
    g.due = 0;
    s.save(g);
    await drive(s, null, down);
  }
  assert.equal(s.goal(id).state, 'BLOCKED', s.goal(id).reason);
  assert.match(s.goal(id).reason, /could not be read.*doctor/);
  s.control(id, 'skip-review');
  await drive(s, () => assert.fail('no inference to publish checked work'));
  assert.equal(s.goal(id).state, 'COMPLETED', s.goal(id).reason);
  assert.equal(work(s.goal(id).p).review, 'skipped');
  assert.equal((await reverify(s, s.goal(id), check)).verification.passed, true);
});
test('a review cannot be skipped before the checks passed', async () => {
  const { s, submit } = fixture();
  const id = submit({ ...direct, review: true });
  s.control(id, 'pause');
  assert.throws(() => s.control(id, 'skip-review'), /checks passed/);
});
test('waiting for quota or the user does not use the working time of a goal', async () => {
  const { s, submit } = fixture();
  const id = submit();
  const left = s.goal(id).deadline - Date.now();
  await drive(s, null, async (r, audit) => {
    const wait = { state: 'WAITING_QUOTA', reset: Date.now() + 5 * 3600000, reason: 'at threshold', at: Date.now() };
    audit(wait);
    return wait;
  });
  tick(s, () => {}, Date.now() + 4 * 3600000);
  assert.equal(s.goal(id).state, 'WAITING_QUOTA', 'not expired while waiting');
  const g = s.goal(id);
  g.idle -= 5 * 3600000;
  g.deadline -= 5 * 3600000;
  s.save(g);
  s.control(id, 'resume');
  assert.ok(Math.abs(s.goal(id).deadline - Date.now() - left) < 5000);
  await drive(s, () => claim());
  assert.equal(s.goal(id).state, 'COMPLETED', s.goal(id).reason);
});
test('a project without registered checks still works, and the report does not claim a check', async () => {
  const { s, submit } = fixture();
  const id = submit({ ...direct, acceptance: { criteria: 'says verified' } });
  await drive(s, () => claim());
  const g = s.goal(id);
  assert.equal(g.state, 'COMPLETED');
  assert.ok(g.p.commit);
  assert.equal(work(g.p).checks, 'none registered');
  assert.match(g.p.current.summary, /no automated check/);
  assert.throws(() => submit({ ...direct, route: 'iterate', acceptance: {} }), /iterate needs/);
});
