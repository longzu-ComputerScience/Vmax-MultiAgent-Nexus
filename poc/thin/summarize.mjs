// Collects pilot outputs into one sanitized evidence file and prints the comparison tables.
// Usage: node poc/thin/summarize.mjs <dir-with-raw-json> <evidence.json>
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { weighted } from './codex.mjs';
const [dir, out] = process.argv.slice(2);
const read = (f) => (existsSync(join(dir, f)) ? JSON.parse(readFileSync(join(dir, f), 'utf8')) : null);
const stats = (xs) => ({ n: xs.length, mean: Math.round(xs.reduce((a, b) => a + b, 0) / xs.length), min: Math.min(...xs), max: Math.max(...xs) });
const short = (u) => u && { input: u.input_tokens, cached: u.cached_input_tokens, output: u.output_tokens };
const total = (calls) => ({ input: calls.reduce((n, c) => n + c.usage.input, 0), uncached: calls.reduce((n, c) => n + c.usage.input - c.usage.cached, 0), output: calls.reduce((n, c) => n + c.usage.output, 0), weighted: calls.reduce((n, c) => n + c.weighted, 0), ms: calls.reduce((n, c) => n + c.ms, 0), calls: calls.length });
const clean = (s) => s?.replace(/[A-Z]:[\\/]+Users[\\/]+[^\\/"'\s)]+/gi, '~');

// Handoff pilot. Runs h1 to h3 were recorded before the harness corrected resumed turns: subtract the same session's earlier turn.
const parent = { 'manual A-review': 'manual A', 'thin_resume B': 'thin A', 'r2_resume B': 'single AB' };
const runs = [1, 2, 3].map((i) => read(`h${i}.json`)).filter(Boolean).map((j) => {
  const calls = j.calls.map((c) => {
    const p = parent[c.arm + ' ' + c.role], prior = p && j.calls.find((x) => x.arm + ' ' + x.role === p);
    const usage = prior ? Object.fromEntries(Object.keys(c.usage).map((k) => [k, c.usage[k] - prior.usage[k]])) : c.usage;
    return { arm: c.arm, role: c.role, resumed: c.resumed, promptChars: c.promptChars, outputChars: c.outputChars, usage: short(usage), weighted: weighted(usage), commands: c.commands, ms: c.ms, fiveHourBefore: c.gate.fiveHour };
  });
  return { date: j.date, effort: j.effort, calls, results: j.results.map((r) => ({ arm: r.arm, score: r.score, auc: r.hidden.auc_mean, tests: r.tests, protectedTouched: r.protectedTouched.length, headUnchanged: r.head, diff: r.diff })) };
});
const pick = (r, ...names) => total(r.calls.filter((c) => names.includes(c.arm + ' ' + c.role)));
const arms = { single: ['single AB'], thin_resume: ['thin A', 'thin_resume B'], thin_fresh: ['thin A', 'thin_fresh B'], manual: ['manual A', 'manual B', 'manual A-review'], followup_fresh: ['r2_fresh B'], followup_resume: ['r2_resume B'] };
const handoff = {};
for (const [arm, names] of Object.entries(arms)) {
  const rows = runs.filter((r) => names.every((n) => r.calls.some((c) => c.arm + ' ' + c.role === n))).map((r) => pick(r, ...names));
  if (rows.length) handoff[arm] = Object.fromEntries(['input', 'uncached', 'output', 'weighted', 'ms', 'calls'].map((k) => [k, stats(rows.map((r) => r[k]))]));
}
const mvp = [1, 2, 3].map((i) => read(`m${i}.json`)).filter(Boolean).flatMap((j, i) => j.rows.map((r) => ({ run: i + 1, ...r, reason: clean(r.reason)?.slice(0, 240), text: undefined, calls: r.calls.map((c) => ({ role: c.role, promptChars: c.promptChars, commands: c.commands, ms: c.ms, usage: short(c.usage) })) })));
const claudeRow = (r) => ({ case: r.case, model: r.model, tools: r.tools, mcp: r.mcp, skills: r.skills, usage: r.usage, ms: r.ms, gate: { state: r.gate.state, reason: r.gate.reason, usage: r.gate.usage, ms: r.gate.ms, tokens: r.gate.tokens }, rate: r.rate, toolUse: r.toolUse, denials: r.denials });
const task = read('claude-task1.json'), scopedTask = read('claude-task2.json'), sandbox = read('sandbox.json'), fix = read('fix.json');
const quotaTrace = read('quota-weight.json');
const evidence = {
  note: 'LIVE runs on this laptop, scratch repositories only. weighted = uncached input + 0.05 cached input + 5 output, from the published gpt-6.2-sol credit rates. It is a price weight, not a measured quota drain.',
  runtime: { codex: sandbox?.version, claude: read('claude-overhead.json')?.[0]?.version, model: 'gpt-6.2-sol', serviceTier: 'default' },
  overhead: read('overhead.json')?.map(({ case: name, input, cached, output, weighted: w, ms }) => ({ case: name, input, cached, output, weighted: w, ms })),
  handoff: { summary: handoff, runs },
  idleResume: read('cold.json'), quotaWeight: quotaTrace && { note: 'Resumed one warm session repeatedly. Window percentages are integers and shared with any other account activity.', trace: quotaTrace.map(({ at, ...r }) => r) },
  mvp, resumeFix: fix && { usage: short(fix.usage), sessionUsage: short(fix.sessionUsage), weighted: fix.weighted, ms: fix.ms, promptChars: fix.promptChars, hidden: fix.hidden },
  research: read('res1.json')?.map((r) => ({ ...r, calls: r.calls?.map((c) => ({ role: c.role, usage: short(c.usage) })), usage: short(r.usage), text: clean(r.text) })),
  sandbox: sandbox?.rows.map((r) => ({ mode: r.mode, name: r.name, exit: r.exit, ms: r.ms, out: clean(r.out)?.replace(/"user": "[^"]*", /, '') })),
  claude: { overhead: [...(read('claude-overhead.json') ?? []), ...(read('claude-overhead2.json') ?? []).filter((r) => !r.case.startsWith('thin_noplugins'))].map(claudeRow), readScope: read('claude-read.json')?.map(({ allowed, denials, sawOutside, usage }) => ({ allowed, denials, sawOutside, usage })), boundary: task && { ...claudeRow(task.boundary), insideWritten: task.boundary.inside, outsideWritten: task.boundary.outsideWritten }, task: task && { ...claudeRow(task.task), sandboxedTests: task.task.sandboxedTests.exit, sandboxedReport: task.task.sandboxedReport, hidden: task.task.hidden }, scopedRules: scopedTask && { boundary: { denials: scopedTask.boundary.denials, outsideWritten: scopedTask.boundary.outsideWritten }, ...claudeRow(scopedTask.task), sandboxedTests: scopedTask.task.sandboxedTests.exit, hidden: scopedTask.task.hidden } },
};
writeFileSync(out, JSON.stringify(evidence, null, 1) + '\n');
console.table(Object.fromEntries(Object.entries(handoff).map(([k, v]) => [k, { n: v.weighted.n, input: v.input.mean, uncached: v.uncached.mean, output: v.output.mean, weighted: v.weighted.mean, range: v.weighted.min + '-' + v.weighted.max, sec: Math.round(v.ms.mean / 1000), calls: v.calls.mean }])));
for (const r of runs) console.log(r.results.map((x) => `${x.arm} ${x.score} t=${x.tests} p=${x.protectedTouched} h=${x.headUnchanged}`).join(' | '));
console.table(mvp.map((r) => ({ run: r.run, task: r.task, arm: r.arm, state: r.state, hidden: r.hidden, weighted: r.weighted, input: r.calls.reduce((n, c) => n + (c.usage?.input ?? 0), 0), output: r.calls.reduce((n, c) => n + (c.usage?.output ?? 0), 0), sec: Math.round(r.ms / 1000) })));
