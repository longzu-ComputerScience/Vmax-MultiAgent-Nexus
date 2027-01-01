import test from 'node:test';
import assert from 'node:assert/strict';
import { compose, parse } from '../dist/flow.js';
import { drive, fixture, ports } from './fixture.mjs';

test('one agent: one turn, the request in the user words, the answer straight to ChatGPT', async () => {
  for (const to of ['codex', 'claude']) {
    const { s, send, path } = fixture(),
      p = ports(['Done: 3 files, tests pass.']);
    const id = send('Sửa lỗi đăng nhập, giữ nguyên API', to);
    await drive(s, p);
    const g = s.goal(id);
    assert.equal(g.state, 'COMPLETED');
    assert.equal(g.answers[to], 'Done: 3 files, tests pass.');
    assert.equal(p.calls.length, 1);
    assert.equal(p.calls[0].cwd, path);
    assert.ok(p.calls[0].text.startsWith('Sửa lỗi đăng nhập, giữ nguyên API\n'));
    assert.ok(p.calls[0].text.length < 34 + 100, p.calls[0].text);
  }
});
test('no prompt limits what an agent may do', async () => {
  const { s, send } = fixture(),
    p = ports(['Plan.\nVMAX: codex_return', 'Built.', 'Good.\nVMAX: done']);
  send('Build it', 'claude+codex');
  await drive(s, p);
  for (const { text } of p.calls) assert.doesNotMatch(text, /do not|don't|must not|only read|leave unchanged|sandbox|commit|allowed|scope|permission/i);
});
test('Claude plans, Codex carries out and reports straight to ChatGPT', async () => {
  const { s, send } = fixture(),
    p = ports(['Step 1, step 2.\nVMAX: codex', 'Built it.']);
  const id = send('Add search', 'claude+codex');
  await drive(s, p);
  const g = s.goal(id);
  assert.equal(g.state, 'COMPLETED');
  assert.deepEqual(p.calls.map((c) => c.agent), ['claude', 'codex']);
  assert.match(p.calls[1].text, /^Add search\n[\s\S]*Plan from Claude:\nStep 1, step 2\./);
  assert.equal(g.agent, 'codex');
  assert.equal(g.answers.codex, 'Built it.');
});
test('context to check goes to the agent that starts, Codex gets the plan made from it', async () => {
  const context = 'Library B may be faster';
  for (const [to, answers, seen] of [
    ['claude+codex', ['ASK\nVMAX: question', 'B is slower, use A.\nVMAX: codex', 'Built with A.'], [true, false, false]],
    ['codex', ['Built.'], [true]],
    ['claude', ['Found it.', 'Fixed.'], [true, true]],
  ]) {
    const { s, send } = fixture(),
      p = ports(answers);
    const id = send('Add search', to, { context });
    await drive(s, p);
    if (to === 'claude+codex') s.reply(id, 'Only for admins');
    // Claude worked alone here and was not told that Codex would follow.
    if (to === 'claude') s.reply(id, 'Fix it', 'codex');
    await drive(s, p);
    assert.deepEqual(p.calls.map((c) => c.text.includes(context)), seen, to);
    assert.equal(s.goal(id).state, 'COMPLETED');
  }
});
test('several rounds: Claude decides, both keep their own session, later messages carry only what is new', async () => {
  const { s, send } = fixture(),
    p = ports(['Measure first.\nVMAX: codex_return', '42 ms', 'Now cache it.\nVMAX: codex_return', '7 ms', 'Enough, 7 ms.\nVMAX: done']);
  const id = send('Make it fast', 'claude+codex');
  await drive(s, p);
  const g = s.goal(id),
    [c1, x1, c2, x2, c3] = p.calls;
  assert.equal(g.state, 'COMPLETED');
  assert.equal(g.agent, 'claude');
  assert.equal(g.answers.claude, 'Enough, 7 ms.');
  assert.ok(c1.session === c2.session && c2.session === c3.session && x1.session === x2.session && c1.session !== x1.session);
  assert.match(c2.text, /^Result from Codex:\n42 ms/);
  assert.equal(x2.text, 'Plan from Claude:\nNow cache it.');
  for (const c of [c2, x2, c3]) assert.doesNotMatch(c.text, /Make it fast/);
});
test('Codex returns to Claude when either of them says so, and only then', async () => {
  for (const [plan, result, back] of [
    // Claude asks Codex in the plan to come back, but closes with the other line itself.
    ['Return to me.\nVMAX: codex', 'Report\nVMAX: codex_return', true],
    ['Plan\nVMAX: codex_return', 'Report', true],
    ['Plan\nVMAX: codex_return', 'Report\nVMAX: codex_return', true],
    ['Plan\nVMAX: codex', 'Report', false],
    ['Plan\nVMAX: codex', 'Report\nVMAX: done', false],
    ['Plan\nVMAX: codex', 'Report. The plan names VMAX: codex_return in its text.', false],
  ]) {
    const { s, send } = fixture(),
      p = ports([plan, result, 'Checked.\nVMAX: done']);
    const id = send('Build it', 'claude+codex');
    for (let i = 0; i < 2; i++) await drive(s, p);
    const g = s.goal(id);
    assert.equal(g.state, 'COMPLETED');
    assert.deepEqual(p.calls.map((c) => c.agent), back ? ['claude', 'codex', 'claude'] : ['claude', 'codex'], plan + ' / ' + result);
    assert.equal(g.agent, back ? 'claude' : 'codex');
    if (!back) continue;
    assert.match(p.calls[2].text, /^Result from Codex:\nReport\n\nEnd with one line: .*codex_return \(its result comes back to you\)/);
    assert.equal(p.calls[2].session, p.calls[0].session);
  }
});
test('a return Codex asked for holds for that turn only', async () => {
  const { s, send } = fixture(),
    p = ports(['One\nVMAX: codex', 'First\nVMAX: codex_return', 'Two\nVMAX: codex', 'Second']);
  const id = send('Build it', 'claude+codex');
  await drive(s, p);
  assert.equal(s.goal(id).state, 'COMPLETED');
  assert.deepEqual(p.calls.map((c) => c.agent), ['claude', 'codex', 'claude', 'codex']);
  assert.equal(p.calls[1].session, p.calls[3].session);
});
test('a waiting message of the user goes before a return Codex asks for', async () => {
  for (const to of ['codex', 'claude']) {
    const { s, send } = fixture();
    let id;
    const p = ports(['Plan\nVMAX: codex', () => (s.reply(id, 'Use port 80', to), 'Report\nVMAX: codex_return'), 'Done.\nVMAX: done']);
    id = send('Build it', 'claude+codex');
    await drive(s, p);
    assert.equal(s.goal(id).state, 'COMPLETED');
    assert.deepEqual(p.calls.map((c) => c.agent), ['claude', 'codex', to]);
    assert.ok(p.calls[2].text.startsWith(to === 'codex' ? 'Use port 80' : 'From Codex:\nReport\n\nUse port 80'), p.calls[2].text);
  }
});
test('a goal of one agent has nobody to return to', async () => {
  for (const to of ['codex', 'claude']) {
    const { s, send } = fixture(),
      p = ports(['Report\nVMAX: codex_return']);
    const id = send('Build it', to);
    await drive(s, p);
    assert.equal(s.goal(id).state, 'COMPLETED');
    assert.equal(s.goal(id).answers[to], 'Report');
    assert.equal(p.calls.length, 1);
  }
});
test('Codex asks Claude, Claude answers, the same sessions go on', async () => {
  const { s, send } = fixture(),
    p = ports(['Use the queue.\nVMAX: codex', 'Which queue, A or B?\nVMAX: question', 'Queue B.\nVMAX: codex', 'Done with B.']);
  const id = send('Wire it', 'claude+codex');
  await drive(s, p);
  assert.equal(s.goal(id).state, 'COMPLETED');
  assert.match(p.calls[2].text, /Which queue, A or B\?/);
  assert.equal(p.calls[1].session, p.calls[3].session);
  assert.equal(p.calls[0].session, p.calls[2].session);
});
test('a question goes to ChatGPT and the answer to the same session', async () => {
  const { s, send } = fixture(),
    p = ports(['Which port?\nVMAX: question', 'Port 80 used.']);
  const id = send('Start it');
  await drive(s, p);
  assert.equal(s.goal(id).state, 'NEEDS_INPUT');
  assert.equal(s.goal(id).answers.codex, 'Which port?');
  s.reply(id, 'Port 80');
  await drive(s, p);
  assert.equal(s.goal(id).state, 'COMPLETED');
  assert.equal(p.calls[1].text, 'Port 80');
  assert.equal(p.calls[0].session, p.calls[1].session);
});
test('an answer the Hub cannot route is kept as it is and never asked for again', async () => {
  const { s, send } = fixture(),
    raw = 'A plan without a closing line. VMAX execute maybe?',
    p = ports([raw, 'Built.']);
  const id = send('Plan it', 'claude+codex');
  await drive(s, p);
  await drive(s, p);
  assert.equal(p.calls.length, 1);
  assert.equal(s.goal(id).state, 'NEEDS_INPUT');
  assert.equal(s.goal(id).answers.claude, raw);
  // ChatGPT decides: hand the plan on without another Claude turn.
  s.reply(id, '', 'codex');
  await drive(s, p);
  assert.equal(p.calls[1].agent, 'codex');
  assert.match(p.calls[1].text, /^Plan it\n[\s\S]*From Claude:\nA plan without/);
  assert.equal(s.goal(id).state, 'COMPLETED');
});
test('ChatGPT can bring in the other agent at any time', async () => {
  const { s, send } = fixture(),
    p = ports(['Found the cause in b.js.', 'Fixed.']);
  const id = send('Why does it crash?', 'claude');
  await drive(s, p);
  s.reply(id, 'Fix it', 'codex');
  await drive(s, p);
  assert.match(p.calls[1].text, /From Claude:\nFound the cause in b\.js\.\n\nFix it/);
  assert.equal(s.goal(id).state, 'COMPLETED');
});
test('closing lines are read loosely, text is never lost', () => {
  assert.deepEqual(parse('Plan\n\n**VMAX: codex_return**'), { report: 'Plan', signal: 'codex_return' });
  assert.deepEqual(parse('x\nVMAX: question: which one?'), { report: 'x\nwhich one?', signal: 'question' });
  assert.deepEqual(parse('use VMAX: done in text\nmore'), { report: 'use VMAX: done in text\nmore' });
  assert.equal(parse('x\nVMAX: execute_and_return').signal, 'codex_return');
  assert.equal(parse('x\nVMAX: needs_user').signal, 'question');
  assert.deepEqual(parse('x\nVMAX: codexish'), { report: 'x\nVMAX: codexish' });
});
test('indentation at the start of an answer is part of it', () => {
  assert.deepEqual(parse('    x = 1\n    y = 2\n\nVMAX: codex\n'), { report: '    x = 1\n    y = 2', signal: 'codex' });
  assert.equal(parse(' \n').report, '');
});
test('a session open elsewhere learns where the project is, once', () => {
  const g = { agent: 'codex', told: {}, brief: { to: 'codex', text: 'Do it' } },
    project = { id: 'p', repo: 'C:\\w\\repo', workspace: 'C:\\w' };
  assert.match(compose(g, project, 'C:\\w'), /Project folder: C:\\w\\repo/);
  assert.doesNotMatch(compose(g, project, 'c:/w/repo/'), /Project folder/);
  assert.equal(compose({ ...g, told: { codex: true }, message: 'more' }, project, 'C:\\w'), 'more');
});
