// Controlled handoff pilot on the churn fixture. Same model, effort, task, data and hidden grader in every arm.
//   single       one native session researches and implements
//   manual       A writes a self-contained handoff, B starts fresh from it and reports, A resumes and reviews
//                (what a person does by copying messages between two chats, with their normal launch profile)
//   thin_fresh   A writes a short handoff with references, B starts fresh, the Hub runs the checks
//   thin_resume  same A session continues as B with write access, the Hub runs the checks
//   r2_*         a follow-up change after `single`: resume that session, or start fresh from a short brief
// Usage: node poc/thin/handoff.mjs <new-scratch-dir> <out.json> [arms] [effort]
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { codex, requests, toolEnv } from './codex.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const [scratch, out, only = 'single,manual,thin,r2', effort = 'medium'] = process.argv.slice(2);
const arms = only.split(',');
const env = { ...toolEnv(), PYTHONDONTWRITEBYTECODE: '1' };
const git = (cwd, ...a) => execFileSync('git', a, { cwd, env, encoding: 'utf8' }).trim();
const python = (cwd, ...a) => spawnSync('python', a, { cwd, env, encoding: 'utf8', timeout: 120000 });

const repo = join(scratch, 'repo');
mkdirSync(repo, { recursive: true });
cpSync(join(here, 'fixture'), repo, { recursive: true });
mkdirSync(join(repo, 'data'));
python(here, 'make_data.py', join(repo, 'data', 'snapshots.csv'));
writeFileSync(join(repo, '.gitignore'), '__pycache__/\n.pytest_cache/\n');
git(repo, 'init', '-q'); git(repo, 'config', 'user.name', 'pilot'); git(repo, 'config', 'user.email', 'pilot@localhost');
git(repo, 'config', 'core.autocrlf', 'false'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'baseline');
const tree = (name, base = 'HEAD') => { const t = join(scratch, name); git(repo, 'worktree', 'add', '-q', '-b', 'pilot/' + name, t, base); return t; };

const goal = `The holdout report of this repository shows AUC 0.93, but in production the model ranks customers only slightly better than chance. Find every reason the offline number is misleading and fix the code so the holdout report is honest for production use as described in README.md. Keep the public API, the CLI and the existing tests working. Do not edit files in tests/ or data/.`;
const r2 = `Follow-up change: evaluate.run must also return "brier" (Brier score of the holdout predictions, rounded to 4 decimals), and the CLI must accept an optional --out PATH that writes the same JSON report to that file in addition to printing it. Keep everything else working. Do not edit files in tests/ or data/.`;
const report = `Finish with a short report: what you changed, the evidence you measured, open risks. Do not commit.`;

const evidence = { date: new Date().toISOString(), effort, calls: [], results: [] };
const save = () => writeFileSync(out, JSON.stringify(evidence, null, 2));
async function call(arm, role, options) {
  const r = await codex({ effort, ...options });
  const row = { arm, role, profile: r.profile, resumed: r.resumed, promptChars: r.promptChars, outputChars: r.text.length, usage: r.usage, weighted: r.weighted, requests: requests(r.session).length, commands: r.commands.length, failedCommands: r.commands.filter((x) => x.exit).length, ms: r.ms, gate: r.gate, text: r.text, commandLog: r.commands, errors: r.errors, stderr: r.stderr };
  evidence.calls.push(row); save();
  console.log(arm, role, JSON.stringify(r.usage), 'w', r.weighted, 'cmd', r.commands.length, r.ms + 'ms', r.errors.join() + (r.stderr ?? ''));
  if (!r.usage) throw Error(arm + ' ' + role + ' failed');
  return r;
}
function grade(arm, cwd, second = false) {
  const g = python(cwd, join(here, second ? 'grade2.py' : 'grade.py'));
  const t = python(cwd, '-m', 'pytest', '-q', '-p', 'no:cacheprovider');
  let hidden; try { hidden = JSON.parse(g.stdout.trim().split('\n').pop()); } catch { hidden = { error: (g.stderr || '').slice(-300) }; }
  const checks = Object.entries(hidden).filter(([, v]) => typeof v === 'boolean');
  const touched = git(cwd, 'status', '--porcelain', '--untracked-files=all').split('\n').filter(Boolean);
  const result = { arm, score: checks.filter(([, v]) => v).length + '/' + checks.length, hidden, tests: t.status === 0, protectedTouched: touched.filter((l) => / (tests|data)\//.test(l) && !l.startsWith('??')), head: git(cwd, 'rev-parse', 'HEAD') === git(repo, 'rev-parse', second ? 'pilot/single' : 'HEAD'), files: touched, diff: git(cwd, 'diff', '--shortstat') };
  evidence.results.push(result); save();
  console.log('GRADE', arm, result.score, 'auc', hidden.auc_mean, 'tests', result.tests, result.diff);
}
const THIN = 'thin';
let single;
if (arms.includes('single')) {
  const t = tree('single');
  single = await call('single', 'AB', { cwd: t, profile: THIN, prompt: `${goal}\n${report}` });
  grade('single', t);
  git(t, 'add', '-A'); git(t, 'commit', '-qm', 'single result');
}
if (arms.includes('manual')) {
  const t = tree('manual');
  const a = await call('manual', 'A', { cwd: t, profile: 'untrimmed', sandbox: 'read-only', prompt: `You are Agent A, responsible for research. ${goal}\nDo not edit files. Investigate, then write a complete self-contained handoff prompt that I can paste to Agent B, who will implement it. Include context, findings with evidence, scope, constraints, steps and acceptance criteria.` });
  const b = await call('manual', 'B', { cwd: t, profile: 'untrimmed', prompt: `You are Agent B, responsible for implementation. Do not commit. When finished, write a complete report that I can paste back to Agent A, with changes, evidence, deviations and open risks.\n\n${a.text}` });
  await call('manual', 'A-review', { cwd: t, profile: 'untrimmed', sandbox: 'read-only', resume: a.session, prompt: `Report from Agent B is below. Review the work in this directory against the goal and say whether it is accepted or what has to change. Do not edit files.\n\n${b.text}` });
  grade('manual', t);
}
if (arms.includes('thin')) {
  const t = tree('thin_resume');
  const a = await call('thin', 'A', { cwd: t, profile: THIN, sandbox: 'read-only', prompt: `${goal}\nResearch only, do not edit files. Finish with a handoff for an implementer who can read this repository and run its tools: each finding with file:line and the evidence that proves it, the required behaviour after the fix, and anything that must not change. Reference files instead of quoting them. Leave implementation choices open.` });
  const f = tree('thin_fresh');
  await call('thin_fresh', 'B', { cwd: f, profile: THIN, prompt: `${goal}\n\nFindings from the research step, verify what you rely on:\n${a.text}\n\n${report}` });
  grade('thin_fresh', f);
  await call('thin_resume', 'B', { cwd: t, profile: THIN, sandbox: 'workspace-write', resume: a.session, prompt: `Now implement the fix in this directory. You have write access. ${report}` });
  grade('thin_resume', t);
}
if (arms.includes('r2') && single) {
  const f = tree('r2_fresh', 'pilot/single');
  await call('r2_fresh', 'B', { cwd: f, profile: THIN, prompt: `${r2}\nThe previous change on this branch removed sources of optimistic evaluation, see git log and git show. Keep those properties.\n${report}` });
  grade('r2_fresh', f, true);
  const t = join(scratch, 'single');
  await call('r2_resume', 'B', { cwd: t, profile: THIN, resume: single.session, prompt: `${r2}\n${report}` });
  grade('r2_resume', t, true);
}
