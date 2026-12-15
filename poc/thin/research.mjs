// Research task: MVP route (pre-registered URL, 12k characters per source, reviewer) against one native session with web search.
// Ground truth from the Python 3.14 release notes, pathlib section: Path.copy, copy_into, move, move_into and Path.info.
// Usage: node poc/thin/research.mjs <new-scratch-dir> <out.json>
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { codex, requests, toolEnv, weighted } from './codex.mjs';
const here = dirname(fileURLToPath(import.meta.url));
const [scratch, out] = process.argv.slice(2);
const repo = join(scratch, 'repo'), home = join(scratch, 'home'), inbox = join(scratch, 'in');
for (const d of [repo, home, inbox]) mkdirSync(d, { recursive: true });
writeFileSync(join(repo, 'README.md'), '# notes\n');
const git = (...a) => execFileSync('git', a, { cwd: repo, env: toolEnv(), encoding: 'utf8' });
git('init', '-q'); git('add', '-A'); git('-c', 'user.name=pilot', '-c', 'user.email=pilot@localhost', 'commit', '-qm', 'baseline');
const url = 'https://docs.python.org/3/whatsnew/3.14.html';
const objective = 'Which methods and attributes were added to pathlib.Path in Python 3.14? List every name with one line on what it does, and cite the official source.';
const truth = ['copy', 'copy_into', 'move', 'move_into', 'info'];
const score = (t) => truth.filter((n) => new RegExp('\\b' + n + '\\b').test(t ?? '')).length + '/' + truth.length;
const rows = [];
const add = (r) => { rows.push(r); writeFileSync(out, JSON.stringify(rows, null, 2)); console.log(JSON.stringify(r)); };

const cli = (...a) => JSON.parse(spawnSync(process.execPath, [join(here, '../../bin/vmax.mjs'), ...a, '--home', home], { encoding: 'utf8', windowsHide: true }).stdout);
writeFileSync(join(inbox, 'policy.json'), JSON.stringify({ sources: [url], providers: ['codex'] }));
writeFileSync(join(inbox, 'brief.json'), JSON.stringify({ objective, route: 'research', sources: [url] }));
cli('project', 'add', 'pilot', '--repo', repo, '--policy-file', join(inbox, 'policy.json'));
let t0 = Date.now(), r = cli('goal', 'create', '--project', 'pilot', '--key', 'r1', '--brief-file', join(inbox, 'brief.json'));
const id = r.id;
while (id && Date.now() - t0 < 600000) { r = cli('goal', 'report', id); if (['COMPLETED', 'BLOCKED', 'STAGNATED', 'EXHAUSTED', 'FAILED', 'AWAITING_APPROVAL'].includes(r.state)) break; await delay(1500); }
add({ arm: 'mvp_research', state: r.state, reason: r.reason ?? r.error, ms: Date.now() - t0, calls: r.runs?.map((x) => ({ role: x.role, usage: x.usage })), weighted: r.runs?.reduce((n, x) => n + (x.usage ? weighted(x.usage) : 0), 0), score: score(r.answer), text: r.answer });
cli('stop');
t0 = Date.now();
const n = await codex({ cwd: repo, profile: 'thin', sandbox: 'read-only', effort: 'low', prompt: objective + ' Do not edit files.' });
add({ arm: 'native_research', ms: Date.now() - t0, usage: n.usage, weighted: n.weighted, requests: requests(n.session).length, items: n.items, score: score(n.text), text: n.text });
