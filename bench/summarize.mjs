// Collect every saved run into one compact JSON, no model is called.
// node bench/summarize.mjs [OUT.json]. Tokens stay per provider and are never added across providers.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const work = process.env.BENCH_WORK ?? join(homedir(), 'Documents', 'vmax04', 'bench');
const out = process.argv[2];
const sum = (rows, key) => rows.reduce((n, r) => n + (r.usage?.[key] ?? 0), 0);
const known = (rows) => rows.every((r) => r.usage);
const rows = [];
for (const name of readdirSync(work).sort()) {
  const file = join(work, name, 'result.json');
  if (!existsSync(file)) continue;
  const r = JSON.parse(readFileSync(file, 'utf8'));
  const runs = r.turns.flatMap((t) => t.runs);
  // The coordinator in arm `hub` is a stand-in for ChatGPT. Its tokens are reported apart.
  const agents = runs.filter((x) => x.role !== 'coordinator');
  const coordinator = runs.filter((x) => x.role === 'coordinator');
  const byProvider = {};
  for (const p of ['claude', 'codex']) {
    const mine = agents.filter((x) => x.provider === p);
    if (!mine.length) continue;
    byProvider[p] = { runs: mine.length, input: sum(mine, 'input_tokens'), cached: sum(mine, 'cached_input_tokens'), cacheWrite: sum(mine, 'cache_write_input_tokens'), output: sum(mine, 'output_tokens'), seconds: Math.round(mine.reduce((n, x) => n + (x.seconds ?? 0), 0)), complete: known(mine) };
  }
  const last = r.turns.at(-1).grade;
  const pass = r.turns.reduce((n, t) => n + t.grade.pass, 0), total = r.turns.reduce((n, t) => n + t.grade.pass + t.grade.fail, 0);
  rows.push({
    name, task: r.task, arm: r.arm, rep: Number(r.rep), commit: r.commit, at: r.at,
    claudeVersion: r.quotaBefore?.claude?.version, codexVersion: r.quotaBefore?.codex?.version,
    outcome: r.failure ?? 'COMPLETED', finalPass: last.pass + '/' + (last.pass + last.fail), allTurnsPass: pass + '/' + total, failed: last.failed,
    seconds: Math.round(r.seconds), userPrompts: r.prompts, questionsAsked: r.interventions?.length ?? 0, waitedQuota: !!r.waitedQuota,
    agents: byProvider,
    simulatedCoordinator: coordinator.length ? { requests: coordinator.length, input: sum(coordinator, 'input_tokens'), cached: sum(coordinator, 'cached_input_tokens'), output: sum(coordinator, 'output_tokens'), seconds: Math.round(coordinator.reduce((n, x) => n + x.seconds, 0)), note: 'GPT-6.2 Sol standing in for ChatGPT, not a measurement of ChatGPT' } : undefined,
    hubRounds: r.hub?.rounds, hubState: r.hub?.state,
    reviews: r.reviews?.map((v) => ({ before: v.grade.pass + '/' + (v.grade.pass + v.grade.fail), failedBefore: v.grade.failed })),
    leak: r.leak, quotaBefore: Object.fromEntries(Object.entries(r.quotaBefore ?? {}).map(([k, q]) => [k, { fiveHour: q.fiveHour, weekly: q.weekly }])),
    quotaAfter: Object.fromEntries(Object.entries(r.quotaAfter ?? {}).map(([k, q]) => [k, { fiveHour: q.fiveHour, weekly: q.weekly }])),
  });
}
if (out) writeFileSync(out, JSON.stringify({ generated: new Date().toISOString(), runs: rows }, null, 1));
else for (const r of rows) console.log(r.name.padEnd(30), r.outcome.padEnd(10), r.finalPass.padEnd(6), String(r.seconds).padStart(5) + 's', JSON.stringify(Object.fromEntries(Object.entries(r.agents).map(([p, v]) => [p, v.input + '/' + v.cached + '/' + v.output]))), r.reviews ? 'pre-review ' + r.reviews.map((v) => v.before).join(',') : '');
