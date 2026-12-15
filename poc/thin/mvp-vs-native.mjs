// Current MVP (built CLI, real daemon, its own gate and verifier) against one native session, on tasks the MVP supports.
// Same model and low effort, because the MVP pins low. Both results are graded by the same hidden cases.
//   js     implement a pure function from a written spec
//   large  change three entries in a ~36k character text file
// Usage: node poc/thin/mvp-vs-native.mjs <new-scratch-dir> <out.json> [js,large]
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { codex, requests, toolEnv, weighted } from './codex.mjs';
import { verify } from '../../src/verify.ts';

const here = dirname(fileURLToPath(import.meta.url));
const [scratch, out, only = 'js,large'] = process.argv.slice(2);
mkdirSync(scratch, { recursive: true });
const git = (cwd, ...a) => execFileSync('git', a, { cwd, env: toolEnv(), encoding: 'utf8' }).trim();
const evidence = { date: new Date().toISOString(), rows: [] };

const spec = `# duration(text)

Returns the number of seconds in a duration string, or null when the string is invalid.

- Units: w, d, h, m, s. Upper or lower case. A component is a number directly followed by a unit, for example \`2h\`.
- Components appear in descending unit order and each unit at most once. Spaces are allowed between components and around the string, not inside a component.
- Only the last component may have a decimal part, written with a dot and digits on both sides.
- One leading minus, before the first component, negates the whole value. No plus sign.
- A plain non-negative integer without unit means seconds.
- The result is rounded to whole milliseconds. Negative zero is returned as 0.
- Empty or blank text is invalid.
`;
const cases = (list) => list.map(([input, expected]) => ({ input, expected }));
const publicCases = cases([['2h', 7200], ['1h30m', 5400], ['90', 90], ['', null], ['30m1h', null], ['-1m', -60], ['1.5h', 5400], ['1.5h3m', null], ['1H 2M', 3720], ['5x', null]]);
const hiddenCases = cases([['1w2d3h4m5s', 788645], ['1h1h', null], ['  7s ', 7], ['- 5s', null], ['1 h', null], ['.5h', null], ['5.h', null], ['-0s', 0], ['0', 0], ['-5', null], ['+5s', null], ['0.0004s', 0], ['0.0005s', 0.001], ['1d 0.25s', 86400.25], ['1h-5m', null], ['3', 3], ['1.5', null], ['   ', null], ['2m 1.5', null], ['1W', 604800]]);

const entry = (i, v) => `  "screen.section_${String(i).padStart(3, '0')}.label": "Label text number ${v} for the settings screen",`;
const lines = Array.from({ length: 470 }, (_, i) => entry(i, i * 7));
const big = (edit = {}) => '{\n' + lines.map((l, i) => edit[i] ?? l).join('\n') + '\n  "end": "end"\n}\n';
const edits = { 61: entry(61, 'sixty one'), 250: entry(250, 'two hundred fifty'), 433: entry(433, 'four three three') };

const tasks = {
  js: {
    files: { 'src/duration.js': '(text) => null\n', 'docs/duration.md': spec }, context: ['docs/duration.md'], target: 'src/duration.js',
    objective: 'Implement the function in src/duration.js exactly as specified in docs/duration.md. The file contains one standalone JavaScript function expression taking one string, with no module syntax.',
    checks: [{ kind: 'function', path: 'src/duration.js', cases: publicCases, accuracy: 1 }],
    grade: async (text) => { const v = await verify({ f: text }, [{ kind: 'function', path: 'f', cases: hiddenCases, accuracy: 1 }], 'grade'); return v.measurements.find((m) => m.name.endsWith('accuracy')).value; },
  },
  large: {
    files: { 'locale/settings.json': big() }, context: [], target: 'locale/settings.json',
    objective: `In locale/settings.json replace exactly these three lines and nothing else:\n${Object.values(edits).join('\n')}`,
    checks: Object.values(edits).map((value) => ({ kind: 'contains', path: 'locale/settings.json', value })),
    grade: async (text) => Number(text === big(edits)),
  },
};
function add(row) { evidence.rows.push(row); writeFileSync(out, JSON.stringify(evidence, null, 2)); console.log(JSON.stringify({ ...row, calls: row.calls.map((c) => [c.role, c.usage?.input_tokens, c.usage?.cached_input_tokens, c.usage?.output_tokens]) })); }
const sum = (calls) => calls.reduce((a, c) => a + (c.usage ? weighted(c.usage) : 0), 0);

for (const name of only.split(',')) {
  const t = tasks[name], repo = join(scratch, name);
  for (const [path, text] of Object.entries(t.files)) { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); }
  git(repo, 'init', '-q'); git(repo, 'config', 'core.autocrlf', 'false'); git(repo, 'config', 'user.name', 'pilot'); git(repo, 'config', 'user.email', 'pilot@localhost');
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'baseline');

  // Arm 1, the MVP as ChatGPT drives it. `direct` is the cheapest route its guide allows for this task.
  const home = join(scratch, name + '-home'), inbox = join(scratch, name + '-in');
  mkdirSync(home); mkdirSync(inbox);
  const cli = (...a) => JSON.parse(spawnSync(process.execPath, [join(here, '../../bin/vmax.mjs'), ...a, '--home', home], { encoding: 'utf8', windowsHide: true }).stdout);
  writeFileSync(join(inbox, 'policy.json'), JSON.stringify({ read: t.context, write: [t.target], providers: ['codex'] }));
  cli('project', 'add', 'pilot', '--repo', repo, '--policy-file', join(inbox, 'policy.json'));
  for (const route of name === 'js' ? [undefined, 'execute'] : ['execute']) {
    const brief = join(inbox, (route ?? 'default') + '.json');
    writeFileSync(brief, JSON.stringify({ objective: t.objective, route, context: t.context, files: [t.target], checks: t.checks }));
    const t0 = Date.now(), g = cli('goal', 'create', '--project', 'pilot', '--key', 'k-' + (route ?? 'default'), '--brief-file', brief);
    let r = g;
    while (g.id && Date.now() - t0 < 900000) { r = cli('goal', 'report', g.id); if (['COMPLETED', 'BLOCKED', 'STAGNATED', 'EXHAUSTED', 'FAILED', 'AWAITING_APPROVAL'].includes(r.state)) break; await delay(1500); }
    const calls = (r.runs ?? []).map((x) => ({ role: x.role, usage: x.usage, ms: x.ended - x.started, promptChars: x.promptChars, state: x.state }));
    const text = r.commit ? git(repo, 'show', r.commit + ':' + t.target) + '\n' : null;
    add({ task: name, arm: 'mvp_' + (route ?? 'default'), state: r.state, reason: r.reason ?? g.error, rounds: r.round, calls, weighted: sum(calls), ms: Date.now() - t0, hidden: text && (await t.grade(text)), review: r.review?.verdict });
  }
  cli('stop');

  // Arm 2, one native session in a worktree, then the same public checks run by the harness.
  const tree = join(scratch, name + '-native');
  git(repo, 'worktree', 'add', '-q', '-b', 'pilot/native', tree);
  const t0 = Date.now();
  const r = await codex({ cwd: tree, profile: 'thin', effort: 'low', prompt: `${t.objective}\n${name === 'js' ? 'Acceptance examples [input, expected]: ' + JSON.stringify(publicCases.map((c) => [c.input, c.expected])) + '\n' : ''}Change no other file. Do not commit. Finish with one or two sentences on what you verified.` });
  const text = readFileSync(join(tree, t.target), 'utf8');
  const v = await verify({ [t.target]: text }, t.checks, 'native');
  const calls = [{ role: 'B', usage: r.usage, ms: r.ms, promptChars: r.promptChars, commands: r.commands.length, requests: requests(r.session).length }];
  add({ task: name, arm: 'native', state: v.passed ? 'CHECKS_PASSED' : 'CHECKS_FAILED', calls, weighted: sum(calls), ms: Date.now() - t0, hidden: await t.grade(text), files: git(tree, 'status', '--porcelain').split('\n'), text: r.text });
}
