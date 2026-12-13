// Runtime discovery for Codex and Claude Code executables.
// Order: explicit env override -> PATH -> official standalone install -> newest VS Code extension build.
// Never hardcodes an extension version. Each candidate is validated by running `--version`.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, delimiter, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const isWin = process.platform === 'win32';
const exe = (n) => (isWin ? `${n}.exe` : n);

function versionOf(path) {
  try {
    const out = execFileSync(path, ['--version'], { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] });
    const m = out.match(/(\d+)\.(\d+)\.(\d+)/);
    return m ? { raw: out.trim(), parts: m.slice(1).map(Number) } : null;
  } catch {
    return null;
  }
}

const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

function onPath(name) {
  const dirs = (process.env.PATH || '').split(delimiter);
  const names = isWin ? [`${name}.exe`, `${name}.cmd`] : [name];
  for (const d of dirs) for (const n of names) {
    const p = join(d, n);
    if (existsSync(p)) return p;
  }
  return null;
}

function extensionCandidates(prefix, relBin) {
  const root = join(homedir(), '.vscode', 'extensions');
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((d) => d.startsWith(prefix))
    .map((d) => join(root, d, ...relBin))
    .filter(existsSync);
}

function pickNewest(cands, source) {
  const ok = cands.map((p) => ({ path: p, v: versionOf(p), source })).filter((c) => c.v);
  ok.sort((a, b) => cmp(b.v.parts, a.v.parts));
  return ok[0] || null;
}

export function discover(agent) {
  const spec = {
    codex: {
      env: 'VMAX_CODEX_PATH',
      bin: 'codex',
      standalone: [],
      ext: ['openai.chatgpt-', ['bin', 'windows-x86_64', exe('codex')]],
    },
    claude: {
      env: 'VMAX_CLAUDE_PATH',
      bin: 'claude',
      standalone: [join(homedir(), '.local', 'bin', exe('claude'))],
      ext: ['anthropic.claude-code-', ['resources', 'native-binary', exe('claude')]],
    },
  }[agent];
  if (!spec) throw new Error(`unknown agent ${agent}`);

  const tried = [];
  const envP = process.env[spec.env];
  if (envP) {
    const c = pickNewest([envP], 'env');
    if (c) return { ...c, tried };
    tried.push({ source: 'env', path: envP, ok: false });
  }
  const p = onPath(spec.bin);
  if (p) {
    const c = pickNewest([p], 'PATH');
    if (c) return { ...c, tried };
    tried.push({ source: 'PATH', path: p, ok: false });
  }
  const s = pickNewest(spec.standalone.filter(existsSync), 'standalone');
  if (s) return { ...s, tried };
  const e = pickNewest(extensionCandidates(...spec.ext), 'vscode-extension');
  if (e) return { ...e, tried };
  return { path: null, v: null, source: null, tried };
}

// Environment for subscription-only runs: strip every variable that would switch a CLI to API-key billing.
const BILLING_VARS = ['OPENAI_API_KEY', 'CODEX_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'];
// Nested-session markers from a parent Claude Code process.
const NESTING_VARS = ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SSE_PORT'];

export function subscriptionEnv(extra = {}) {
  const env = { ...process.env };
  const removed = [];
  for (const k of [...BILLING_VARS, ...NESTING_VARS]) if (k in env) { delete env[k]; removed.push(k); }
  return { env: { ...env, ...extra }, removed };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  for (const a of ['codex', 'claude']) {
    const r = discover(a);
    console.log(JSON.stringify({ agent: a, path: r.path, version: r.v?.raw, source: r.source }));
  }
}
