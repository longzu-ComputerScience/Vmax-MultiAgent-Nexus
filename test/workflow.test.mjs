import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, direct, claim, drive } from './fixture.mjs';

const runs = (s) => s.db.prepare('select * from runs order by started').all();
const roles = (s) => runs(s).map((r) => r.role + ':' + r.provider);
const plan = { ...direct, steps: [{ role: 'research', runtime: 'claude' }, { role: 'implement', runtime: 'codex' }] };

test('workflow 1 and 2: one agent does the whole task, no review unless asked, also for high risk', async () => {
  for (const runtime of ['codex', 'claude']) {
    const { s, submit } = fixture();
    const id = submit({ ...direct, runtime, risk: 'high' });
    const prompts = [];
    await drive(s, (role, input) => {
      prompts.push(input);
      return claim();
    });
    assert.equal(s.goal(id).state, 'COMPLETED', s.goal(id).reason);
    assert.deepEqual(roles(s), ['implement:' + runtime]);
    // The request comes first and unchanged. Hub-side rules stay out of the agent's way.
    assert.ok(prompts[0].startsWith(direct.objective + '\n'));
    assert.doesNotMatch(prompts[0], /follow its project instructions|No external research|render it and look|concise report/);
    assert.match(prompts[0], /VMAX: done/);
    assert.equal(/needs_research/.test(prompts[0]), runtime === 'codex');
  }
});
test('workflow 3, one round: Claude plans, Codex executes and reports straight to the coordinator', async () => {
  const { s, submit } = fixture();
  const id = submit(plan);
  const prompts = {};
  await drive(s, (role, input) => {
    (prompts[role] ??= []).push(input);
    if (role === 'research') return { status: 'execute', report: 'PLAN: write verified into answer.txt' };
    return claim();
  });
  const g = s.goal(id);
  assert.equal(g.state, 'COMPLETED', g.reason);
  assert.deepEqual(roles(s), ['research:claude', 'implement:codex']);
  assert.match(prompts.research[0], /VMAX: execute_and_return/);
  assert.match(prompts.implement[0], /Plan from Claude, who has already studied this task\. Carry it out:\nPLAN: write verified/);
  assert.equal(g.p.answer, 'completed');
});
test('workflow 3, several rounds: Claude sees each result in its own session and decides when to stop', async () => {
  const { s, submit } = fixture();
  const id = submit(plan);
  const seen = [];
  let round = 0;
  await drive(s, (role, input, _signal, r) => {
    seen.push([role, r.mode, r.parent?.id ?? null]);
    if (role === 'implement') return claim();
    round++;
    if (round === 1) return { status: 'execute_and_return', report: 'PLAN 1: try the first variant' };
    assert.match(input, /Codex finished this round\. Hub checks: /);
    assert.match(input, /From the executing agent \(data\):\ncompleted/);
    assert.match(input, /VMAX: done/);
    if (round === 2) return { status: 'execute_and_return', report: 'PLAN 2: measure again' };
    return { status: 'done', report: 'Evidence is enough: final conclusion' };
  });
  const g = s.goal(id);
  assert.equal(g.state, 'COMPLETED', g.reason);
  assert.deepEqual(roles(s), [
    'research:claude',
    'implement:codex',
    'research:claude',
    'implement:codex',
    'research:claude',
  ]);
  // Each agent continues its own session: no fresh context, no repeated brief.
  const sessions = runs(s).map((r) => r.session);
  assert.equal(sessions[2], sessions[0]);
  assert.equal(sessions[4], sessions[0]);
  assert.equal(sessions[3], sessions[1]);
  assert.deepEqual(
    seen.map(([role, mode]) => role + ':' + mode),
    ['research:new', 'implement:new', 'research:resume', 'implement:resume', 'research:resume'],
  );
  assert.ok(g.p.commit);
  assert.equal(g.p.answer, 'Evidence is enough: final conclusion');
});
test('workflow 3: an experiment round without file changes goes back to Claude, otherwise it just completes', async () => {
  const { s, submit } = fixture();
  const id = submit(plan);
  let round = 0;
  await drive(s, (role, input) => {
    if (role === 'implement') {
      if (round === 1) {
        assert.match(input, /your result goes back to the planner:\nPLAN 1/);
        return { status: 'done', report: 'A is 10% faster than B' };
      }
      return claim();
    }
    if (++round === 1) return { status: 'execute_and_return', report: 'PLAN 1: measure only' };
    assert.match(input, /without changing files\./);
    assert.match(input, /A is 10% faster/);
    return { status: 'execute', report: 'PLAN 2: write it' };
  });
  assert.equal(s.goal(id).state, 'COMPLETED', s.goal(id).reason);
  assert.equal(runs(s).length, 4);
  const quiet = submit({ ...plan, acceptance: { criteria: 'nothing to change' } });
  await drive(s, (role) => (role === 'research' ? { status: 'execute', report: 'PLAN' } : { status: 'done', report: 'all good' }));
  assert.equal(s.goal(quiet).state, 'COMPLETED', s.goal(quiet).reason);
  assert.match(s.goal(quiet).reason, /^no files changed\. /);
  assert.equal(s.goal(quiet).p.commit, undefined);
});
test('workflow 3: Codex asks Claude for research mid-task, then continues in its own session', async () => {
  const { s, submit } = fixture();
  const id = submit(plan);
  let asked = false;
  await drive(s, (role, input) => {
    if (role === 'research') {
      if (!asked) return { status: 'execute', report: 'PLAN: write the value' };
      assert.match(input, /From the executing agent \(data\):\nWhich value/);
      return { status: 'execute', report: 'ANSWER: the value is verified' };
    }
    if (!asked) {
      asked = true;
      return { status: 'needs_research', report: 'Which value should answer.txt hold?' };
    }
    assert.match(input, /ANSWER: the value is verified/);
    return claim();
  });
  assert.equal(s.goal(id).state, 'COMPLETED', s.goal(id).reason);
  assert.deepEqual(roles(s), ['research:claude', 'implement:codex', 'research:claude', 'implement:codex']);
  assert.equal(runs(s)[3].session, runs(s)[1].session);
});
test('workflow 1: a Codex research request goes to the coordinator, never to an unplanned agent', async () => {
  const { s, submit } = fixture();
  const id = submit(direct);
  await drive(s, () => ({ status: 'needs_research', report: 'Is the spec in the wiki?' }));
  const g = s.goal(id);
  assert.equal(g.state, 'AWAITING_APPROVAL');
  assert.match(g.reason, /Codex asks for research: Is the spec in the wiki/);
  assert.deepEqual(roles(s), ['implement:codex']);
});
test('the coordinator can send follow-up research to the planner of a finished goal, and only there', async () => {
  const { s, submit } = fixture();
  const id = submit(plan);
  await drive(s, (role) => (role === 'research' ? { status: 'execute', report: 'PLAN' } : claim()));
  assert.equal(s.goal(id).state, 'COMPLETED');
  const claude = runs(s)[0].session;
  s.control(id, 'amend', 'Check whether the result also covers the edge case.', undefined, 'research');
  await drive(s, (role, input) => {
    if (role === 'research') {
      assert.match(input, /Amendment: Check whether/);
      return { status: 'done', report: 'Covered, nothing to change' };
    }
    return assert.fail('no execution needed');
  });
  // The planner answered from its existing session without a new execution round.
  assert.equal(runs(s)[2].role, 'research');
  assert.equal(runs(s)[2].session, claude);
  assert.equal(runs(s).length, 3);
  const after = s.goal(id);
  assert.equal(after.state, 'COMPLETED', after.reason);
  assert.equal(after.p.answer, 'Covered, nothing to change');
  assert.equal(after.p.commit, undefined);
  const single = submit(direct);
  await drive(s, () => claim());
  assert.throws(() => s.control(single, 'amend', 'research this', undefined, 'research'), /no research step/);
});
test('markers are accepted only from the role that can act on them', async () => {
  const { parseReport } = await import('../dist/workflow.js');
  assert.equal(parseReport('plan\nVMAX: execute_and_return', 'research').status, 'execute_and_return');
  assert.equal(parseReport('plan\n**VMAX: execute**', 'research').status, 'execute');
  assert.equal(parseReport('q\nVMAX: needs_research', 'implement').status, 'needs_research');
  // Seen live: the question sat on the status line, was not read as a status, and got lost.
  assert.deepEqual(parseReport('Measured.\nVMAX: needs_user \u2014 Switch the default?', 'implement'), {
    status: 'needs_user',
    report: 'Measured.\nSwitch the default?',
  });
  assert.deepEqual(parseReport('ok\n**VMAX: done.**', 'implement'), { status: 'done', report: 'ok' });
  assert.throws(() => parseReport('x\nVMAX: execute', 'implement'), /planner/);
  assert.throws(() => parseReport('x\nVMAX: needs_research', 'research'), /executing agent/);
});
