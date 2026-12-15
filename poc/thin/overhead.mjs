// Fixed cost of one Codex request per launch configuration, and which switches lose the shared prompt cache.
// Usage: node poc/thin/overhead.mjs <empty-git-dir> <out.json> <case,case...>   (cases below)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { codex, requests } from './codex.mjs';
const [cwd, out, only] = process.argv.slice(2);
const cases = {
  mvp: { profile: 'mvp' },
  native: { profile: 'native' },
  untrimmed: { profile: 'untrimmed' },
  user: { profile: 'user' },
  ephemeral: { profile: 'untrimmed', ephemeral: true },
  readonly: { profile: 'untrimmed', sandbox: 'read-only' },
  medium: { profile: 'untrimmed', effort: 'medium' },
  ...Object.fromEntries(['apps', 'plugins', 'computer_use', 'browser_use', 'image_generation', 'multi_agent', 'remote_control', 'shell_tool', 'hooks', 'memories', 'goals']
    .map((f) => ['no_' + f, { profile: 'ablate', without: [f] }])),
  no_connectors: { profile: 'ablate', without: ['apps', 'plugins', 'remote_control'] },
  no_web: { profile: 'ablate', config: ['web_search="disabled"'] },
  live_web: { profile: 'ablate', config: ['web_search="live"'] },
  no_project_doc: { profile: 'ablate', config: ['project_doc_max_bytes=0'] },
};
const rows = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : [];
for (const name of only.split(',')) {
  const r = await codex({ cwd, ...cases[name], prompt: 'Reply with exactly: OK' });
  const u = r.usage ?? {};
  rows.push({ case: name, input: u.input_tokens, cached: u.cached_input_tokens, output: u.output_tokens, weighted: r.weighted, ms: r.ms, text: r.text, requests: requests(r.session).length, errors: r.errors, stderr: r.stderr, gate: r.gate });
  console.log(name, u.input_tokens, u.cached_input_tokens, r.weighted, r.text, r.stderr ?? '', r.errors.join());
  writeFileSync(out, JSON.stringify(rows, null, 2));
}
