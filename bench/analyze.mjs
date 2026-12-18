// Paired comparison of saved runs, no model is called: node bench/analyze.mjs [SUMMARY.json]
// Without an argument it reads evidence/benchmark-0.4.json. Claude and Codex are never added together.
// Claude cost uses Sonnet 5.5 list prices per MTok (uncached 2, cache write 2.50, cache read 0.10, output 10).
// Codex cost uses GPT-6.2 Sol credits per MTok (input 50, cached 2.5, output 250). Both are price weights
// for comparison only: the runs used subscriptions and produced no charge.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const file = process.argv[2] ?? join(import.meta.dirname, '..', 'evidence', 'benchmark-0.4.json');
const runs = JSON.parse(readFileSync(file, 'utf8')).runs;
const by = new Map(runs.map((r) => [r.name, r]));
const price = {
  claude: (u) => ((u.input - u.cached - u.cacheWrite) * 2 + u.cacheWrite * 2.5 + u.cached * 0.1 + u.output * 10) / 1e6,
  codex: (u) => ((u.input - u.cached) * 50 + u.cached * 2.5 + u.output * 250) / 1e6,
};
const score = (r) => r.finalPass.split('/').map(Number);
function pair(label, a, b, provider) {
  const rows = [];
  for (const x of runs.filter((r) => r.arm === a && !r.task.startsWith('d1'))) {
    const y = by.get(`${x.task}.${b}.${x.rep}`);
    if (!y || !x.agents[provider] || !y.agents[provider]) continue;
    const [pa, ta] = score(x), [pb] = score(y);
    rows.push({ task: x.task, rep: x.rep, a: pa + '/' + ta, b: pb + '/' + ta, input: [x.agents[provider].input, y.agents[provider].input], output: [x.agents[provider].output, y.agents[provider].output], cost: [price[provider](x.agents[provider]), price[provider](y.agents[provider])], seconds: [x.seconds, y.seconds], outcome: [x.outcome, y.outcome] });
  }
  const total = (k, i) => rows.reduce((n, r) => n + r[k][i], 0);
  const change = (k) => (rows.length ? Math.round((total(k, 1) / total(k, 0) - 1) * 100) + '%' : 'n/a');
  const wins = rows.reduce((n, r) => { const d = Number(r.b.split('/')[0]) - Number(r.a.split('/')[0]); n[d > 0 ? 'b' : d < 0 ? 'a' : 'tie']++; return n; }, { a: 0, tie: 0, b: 0 });
  console.log(`\n${label} (${provider}, ${rows.length} pairs): ${b} vs ${a}`);
  for (const r of rows) console.log(`  ${(r.task + '.' + r.rep).padEnd(24)} ${r.a.padEnd(6)} -> ${r.b.padEnd(6)} input ${r.input.join(' -> ')}  output ${r.output.join(' -> ')}  ${r.seconds.join('s -> ')}s  ${r.outcome[1] === 'COMPLETED' ? '' : r.outcome[1]}`);
  console.log(`  hidden checks: ${b} better ${wins.b}, equal ${wins.tie}, worse ${wins.a}`);
  console.log(`  input ${change('input')}, output ${change('output')}, price weight ${change('cost')}, time ${change('seconds')}`);
}
pair('Hub bridge only', 'claude', 'hub-claude', 'claude');
pair('Hub bridge only', 'codex', 'hub-codex', 'codex');
pair('Same-model review added', 'hub-claude', 'hub-review', 'claude');
pair('Two agents with review', 'claude', 'duo', 'claude');
