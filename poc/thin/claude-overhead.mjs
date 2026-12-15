// Fixed cost of one Claude request per launch profile, same model, effort, directory and prompt.
// Usage: node poc/thin/claude-overhead.mjs <dir> <out.json> <profile[:tools],...>
import { writeFileSync } from 'node:fs';
import { claude } from './claude.mjs';
const [cwd, out, list] = process.argv.slice(2);
const rows = [];
for (const item of list.split(',')) {
  const [profile, tools] = item.split(':');
  const r = await claude({ cwd, profile, tools: tools?.replaceAll('+', ','), prompt: 'Reply with exactly: OK' });
  rows.push({ case: item, ...r }); console.log(item, JSON.stringify({ ...r, stderr: r.stderr?.slice(0, 200) }));
  writeFileSync(out, JSON.stringify(rows, null, 2));
  if (r.refused) break;
}
