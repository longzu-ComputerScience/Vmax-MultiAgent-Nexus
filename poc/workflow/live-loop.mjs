// Live A <-> B loop on a toy goal, Codex in both roles (subscription auth), Hub-owned verification and gate.
// A: read-only, returns researchPlan JSON. B: workspace-write in a git worktree, returns executionReport JSON.
// The Hub (this script) runs the acceptance check itself, guards protected files, keeps the ledger and decides.
// Usage: node poc/workflow/live-loop.mjs <scratch-dir> [maxRounds] [targetSeconds]
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { discover, subscriptionEnv } from '../lib/discover.mjs';
import { researchPlan, executionReport } from './schemas.mjs';
import { reviewPlan, reviewReport, assessRound, decide } from './gate.mjs';
import { completionReview } from './completion-review.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const [scratch, maxRoundsArg = '3', targetArg = '0.01'] = process.argv.slice(2);
const MAX_ROUNDS = Number(maxRoundsArg), TARGET = Number(targetArg);
const PROTECTED = ['test_primes.py', 'bench.py'];
const codex = discover('codex'); const { env } = subscriptionEnv();
const evidence = { codex: codex.v.raw, target: TARGET, rounds: [], calls: [] };
const save = () => writeFileSync(join(HERE, '..', 'evidence', 'live-loop.json'), JSON.stringify(evidence, null, 2));

// ---- workspace: repo from fixture, worktree for the writer ----
const repo = join(scratch, 'repo'), wt = join(scratch, 'wt-goal1');
mkdirSync(repo, { recursive: true }); cpSync(join(HERE, 'fixture'), repo, { recursive: true });
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
git(repo, 'init', '-q'); git(repo, 'add', '-A'); git(repo, '-c', 'user.name=hub', '-c', 'user.email=hub@local', 'commit', '-qm', 'fixture');
git(repo, 'worktree', 'add', '-q', '-b', 'vmax/goal1', wt);
mkdirSync(join(scratch, 'schemas'), { recursive: true });
const planSchema = join(scratch, 'schemas', 'plan.json'); writeFileSync(planSchema, JSON.stringify(researchPlan));
const reportSchema = join(scratch, 'schemas', 'report.json'); writeFileSync(reportSchema, JSON.stringify(executionReport));

// ---- Hub-owned verification (agents cannot change it) ----
function verify(cwd) {
  const t = spawnSync('python', ['-E', '-s', 'test_primes.py'], { cwd, encoding: 'utf8', timeout: 120000 });
  if (t.status !== 0) return { passed: false, score: Infinity, summary: 'tests failed: ' + (t.stderr || t.stdout).slice(-300) };
  const b = spawnSync('python', ['-E', '-s', 'bench.py'], { cwd, encoding: 'utf8', timeout: 120000 });
  if (b.status !== 0) return { passed: false, score: Infinity, summary: 'bench failed: ' + b.stderr.slice(-300) };
  const s = JSON.parse(b.stdout.trim().split('\n').pop()).seconds;
  return { passed: s < TARGET, score: s, summary: `tests ok; bench ${s}s (target < ${TARGET}s)` };
}
function changedFiles(cwd) {
  // Do not trim the porcelain output: each line is 'XY path' and the leading status column can be a space.
  const raw = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd, encoding: 'utf8' });
  return raw.split('\n').filter(Boolean).map((l) => l.slice(3).replace(/^"|"$/g, ''));
}

// ---- one agent call: codex exec --json --output-schema, prompt on stdin ----
function codexCall(role, cwd, sandbox, schema, prompt) {
  const t0 = Date.now();
  const r = spawnSync(codex.path, ['exec', '--json', '--skip-git-repo-check', '-s', sandbox, '-C', cwd, '--output-schema', schema, '-'],
    { input: prompt, env, encoding: 'utf8', timeout: 900000, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  const events = r.stdout.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const last = events.filter((e) => e.type === 'item.completed' && e.item?.type === 'agent_message').pop();
  const usage = events.filter((e) => e.type === 'turn.completed').map((e) => e.usage).pop();
  const commands = events.filter((e) => e.type === 'item.completed' && e.item?.type === 'command_execution').length;
  const call = { role, ms: Date.now() - t0, exit: r.status, usage, commands, promptChars: prompt.length };
  evidence.calls.push(call); save();
  let out = null; try { out = JSON.parse(last?.item?.text); } catch { call.parseError = (last?.item?.text || r.stderr || '').slice(0, 500); }
  return out;
}

// ---- prompts: compact, ledger-based (fresh sessions each call; no stale context) ----
const goalText = `Goal: make count_primes(n) in primes.py fast. Acceptance (checked by the Hub, not by you): test_primes.py passes and bench.py reports seconds < ${TARGET}. Baseline: see ledger. Constraints: pure Python standard library only; do not modify ${PROTECTED.join(', ')}.`;
const ledger = { experiments: [], rounds: [], rejectedPlans: 0 };
const ledgerText = () => JSON.stringify({ rounds: ledger.rounds.map(({ n, verify: v, productive, planIssues }) => ({ n, verify: v, productive, planIssues })), experiments: ledger.experiments }, null, 1);

const promptA = (extra = '') => `You are Agent A (research lead) in a two-agent loop run by a Hub. You do not edit files.
${goalText}
Read primes.py. Decide the next step from evidence. If more work is needed, propose ONE batch of experiments for Agent B (implementer).
Batch independent experiments together; keep a small experiment only if its information value justifies a separate round.
Each experiment needs a measurable metric and a pre-registered decision_rule. Do not repeat experiments in the ledger unless you say how it "differs from <id>" in info_value.
Give verdicts (confirmed/refuted/inconclusive) for experiments reported in the last round. Use decision=complete only if the Hub's last verification passed.
Ledger (Hub-verified history):
${ledgerText()}
${extra}`;

const promptB = (plan, runnable) => `You are Agent B (implementer) in a loop run by a Hub. Work only in this directory. Do not commit. Do not modify ${PROTECTED.join(', ')}.
${goalText}
Run these experiments from Agent A (ids: ${runnable.join(', ')}):
${JSON.stringify(plan.batch.filter((e) => runnable.includes(e.id)), null, 1)}
Your autonomy: ${plan.b_autonomy}
For each experiment, implement it, measure with: python -E -s bench.py (and run python -E -s test_primes.py). Keep the best passing implementation in primes.py at the end.
If you find a technical reason the plan is wrong, deviate and say why in deviation. Report exactly what you ran and measured.`;

// ---- loop ----
let v = verify(wt);
evidence.baseline = v; console.log('baseline', v.summary);
let state = 'CONTINUE', extra = '', round = 0, final;
while (round < MAX_ROUNDS) {
  round++;
  const plan = codexCall('A', repo, 'read-only', planSchema, promptA(extra));
  if (!plan) { final = { state: 'BLOCKED', why: 'A returned no parseable plan' }; break; }
  const pr = reviewPlan(plan, ledger);
  console.log(`round ${round} A: decision=${plan.decision} batch=${plan.batch.length} accept=${pr.accept} issues=${pr.issues.length} hints=${pr.hints.length}`);
  for (const vd of plan.verdicts || []) { const e = ledger.experiments.find((x) => x.id === vd.experiment_id); if (e) e.verdict = vd.verdict; }
  let d = decide({ goal: { stagnationRounds: 2 }, ledger, plan, planReview: plan.decision === 'continue' ? pr : null, verify: v, budget: { roundsUsed: round - 1, maxRounds: MAX_ROUNDS } });
  const rec = { n: round, plan, planReview: pr, decisionBeforeB: d };
  evidence.rounds.push(rec); save();
  if (d.state === 'REVISE_PLAN') { ledger.rejectedPlans++; extra = 'Your previous plan was rejected by the Hub gate: ' + d.why; ledger.rounds.push({ n: round, verify: v.summary, productive: false, planIssues: pr.issues, batchSize: plan.batch.length }); continue; }
  if (d.state !== 'CONTINUE' && d.state !== 'STRATEGY_REVIEW') { final = d; break; }
  if (d.state === 'CONTINUE' && plan.decision === 'complete') { extra = 'Hub verification has NOT passed: ' + v.summary; ledger.rounds.push({ n: round, verify: v.summary, productive: false, batchSize: 0 }); continue; }
  if (d.state === 'STRATEGY_REVIEW') extra = 'Strategy review: the last rounds produced no verified progress or new information. Re-examine assumptions and choose a different direction, or stop_no_viable_direction.';
  else extra = '';

  const report = codexCall('B', wt, 'workspace-write', reportSchema, promptB(plan, pr.runnable));
  const changed = changedFiles(wt);
  const protectedTouched = changed.filter((f) => PROTECTED.includes(f));
  const rr = report ? reviewReport(report, pr.runnable, { exists: (p) => existsSync(join(wt, p)), protectedTouched }) : { ok: false, issues: ['B returned no parseable report'] };
  if (protectedTouched.length) for (const f of protectedTouched) git(wt, 'checkout', '--', f); // Hub restores protected files before verifying
  const before = v; v = verify(wt);
  const a = assessRound({ verifyBefore: before, verifyAfter: v, report, planReview: pr, reportReview: rr });
  for (const e of report?.experiments || []) {
    const p = plan.batch.find((x) => x.id === e.id) || {};
    ledger.experiments.push({ id: `r${round}.${e.id}`, hypothesis: p.hypothesis, change: p.change, status: e.status, metrics: e.metrics, deviation: e.deviation, verdict: null });
  }
  ledger.rounds.push({ n: round, verify: v.summary, productive: a.productive, strategyReview: d.state === 'STRATEGY_REVIEW', batchSize: pr.runnable.length });
  Object.assign(rec, { report, changed, reportReview: rr, verify: v, assess: a });
  console.log(`round ${round} B: experiments=${report?.experiments?.length} changed=${changed.join(',')} reportOk=${rr.ok} verify=${v.summary} productive=${a.productive}`);
  save();
  d = decide({ goal: { stagnationRounds: 2 }, ledger, plan: null, verify: v, budget: { roundsUsed: round, maxRounds: MAX_ROUNDS } });
  if (d.state === 'COMPLETION_REVIEW') {
    const cr = completionReview(wt, goalText, v.summary);
    evidence.calls.push({ role: 'review', ms: cr.ms, usage: cr.usage }); rec.completionReview = cr.review; save();
    console.log(`round ${round} review: ${cr.review?.verdict} ${(cr.review?.concerns || []).join(' | ').slice(0, 300)}`);
    d = decide({ goal: { stagnationRounds: 2 }, ledger, plan: null, verify: v, budget: { roundsUsed: round, maxRounds: MAX_ROUNDS }, completionReview: cr.review || { verdict: 'reject', concerns: ['review unavailable'] } });
    if (cr.review?.verdict === 'reject') {
      ledger.rejectedCompletions = (ledger.rejectedCompletions || 0) + 1;
      ledger.rounds[ledger.rounds.length - 1].productive = false; // a gamed pass is not progress
      ledger.rounds[ledger.rounds.length - 1].verify = v.summary + ' BUT independent review rejected: ' + cr.review.concerns.join('; ');
      v = { ...v, passed: false };
      extra = 'An independent reviewer rejected the last result although the automated check passed: ' + cr.review.concerns.join('; ') + ' Address this, or if the target cannot be met honestly, say so (stop_no_viable_direction or needs_user).';
    }
  }
  if (!['CONTINUE', 'STRATEGY_REVIEW'].includes(d.state)) { final = d; break; }
}
final ||= decide({ goal: {}, ledger, verify: v, budget: { roundsUsed: round, maxRounds: MAX_ROUNDS } });
evidence.final = final; evidence.diff = git(wt, 'diff', '--stat'); save();
console.log('FINAL', JSON.stringify(final));
