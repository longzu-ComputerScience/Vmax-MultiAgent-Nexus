// Does cached input drain the ChatGPT plan window like fresh input? Resume one warm session many times with a trivial turn.
// If raw tokens counted equally, N x context would move the 5h window as much as the same amount of fresh input.
// Usage: node poc/thin/quota-weight.mjs <cwd-of-session> <session-id> <turns> <out.json>
import { writeFileSync } from 'node:fs';
import { codex } from './codex.mjs';
import { discover, preflight } from '../../src/adapters.ts';
const [cwd, session, turns, out] = process.argv.slice(2);
const read = async () => { const q = await preflight(discover('codex'), cwd, 80); return { fiveHour: q.fiveHour, weekly: q.weekly, at: q.at }; };
const sum = { input: 0, cached: 0, output: 0, weighted: 0 }, trace = [{ turn: 0, ...(await read()) }];
for (let n = 1; n <= Number(turns); n++) {
  const r = await codex({ cwd, profile: 'thin', sandbox: 'read-only', effort: 'medium', resume: session, prompt: 'Reply with exactly: OK' });
  sum.input += r.usage.input_tokens; sum.cached += r.usage.cached_input_tokens; sum.output += r.usage.output_tokens; sum.weighted += r.weighted;
  if (n % 8 === 0 || n === Number(turns)) { trace.push({ turn: n, ...sum, ...(await read()) }); console.log(JSON.stringify(trace.at(-1))); writeFileSync(out, JSON.stringify(trace, null, 1)); }
}
console.log(JSON.stringify(trace[0]));
