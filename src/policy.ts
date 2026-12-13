import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, isAbsolute, matchesGlob } from 'node:path';
import { restrictions, type Brief, type Policy, type Role } from './contracts.ts';

export function hash(data: unknown) {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}
export function redact(s: string) {
  return s.replace(
    /(?:sk-|gh[pousr]_|github_pat_|Bearer\s+)[\w./+=-]{6,}|(?:api[_-]?key|password|token|secret)\s*[:=]\s*["']?[^"'\s,}]+|-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gi,
    '[redacted]',
  );
}
export function requireSafeText(s: string) {
  if (s !== redact(s) || s.includes('\0')) throw Error('sensitive or binary input');
  return s;
}
export function localPath(value: string) {
  if (!isAbsolute(value) || (process.platform === 'win32' && !/^[a-z]:[\\/][^:]*$/i.test(value)))
    throw Error('local absolute path required');
  return value;
}
export function safePath(path: string) {
  for (const part of path.split('/')) {
    if (
      !/^[a-zA-Z0-9_][a-zA-Z0-9_. -]*$/.test(part) ||
      /[ .]$/.test(part) ||
      Object.hasOwn(Object.prototype, part) ||
      /^(?:con|nul|prn|aux|com\d|lpt\d)(?:\.|$)/i.test(part) ||
      /^(?:node_modules|kaggle\.json|auth\.json|credentials.*|secrets?.*|.*\.(?:pem|key|pfx)|id_rsa.*|policy\.json|registry\.json|hub\.db)$/i.test(
        part,
      )
    )
      throw Error('unsafe or protected path');
  }
  return path;
}
export function inside(root: string, file: string) {
  const rel = relative(root, file);
  return !!rel && !isAbsolute(rel) && !rel.startsWith('..');
}
export function checkedPath(root: string, path: string) {
  let p = realpathSync(root);
  for (const part of safePath(path).split('/')) {
    p = join(p, part);
    try {
      const s = lstatSync(p);
      if (s.isSymbolicLink() || (s.isFile() && s.nlink !== 1) || !inside(realpathSync(root), realpathSync(p)))
        throw Error('link escape blocked');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
  return p;
}
export function publicUrl(value: string) {
  const url = new URL(value);
  if (
    ![
      'nodejs.org',
      'developer.mozilla.org',
      'code.claude.com',
      'learn.chatgpt.com',
      'www.rfc-editor.org',
      'docs.python.org',
      'www.typescriptlang.org',
      'www.w3.org',
    ].includes(url.hostname) ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash ||
    url.href !== value ||
    !/^\/[a-zA-Z0-9_./-]+$/.test(url.pathname)
  )
    throw Error('unsupported public source');
  return value;
}
export function globalPolicy(home: string) {
  const p = join(home, 'policy.json');
  return restrictions.parse(existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : {});
}
export function authorize(global: Policy, project: Policy, b: Brief) {
  const layers = [global, project, b.policy];
  const route = b.route ?? (!b.files.length ? 'research' : b.risk === 'routine' ? 'execute' : 'iterate');
  const research = route === 'research';
  if (research && (b.files.length || b.checks.length || !(b.sources.length || b.context.length)))
    throw Error('research requires sources or context and no write scope');
  if (
    !research &&
    (!b.files.length ||
      !b.checks.length ||
      b.files.some((f) => !b.checks.some((c) => c.path === f)) ||
      b.checks.some((c) => !b.files.includes(c.path)))
  )
    throw Error('each editable file needs acceptance checks');
  const reads = [...new Set([...b.files, ...b.context])];
  if (new Set(reads.map((f) => f.toLowerCase())).size !== reads.length) throw Error('path alias');
  for (const f of reads) {
    safePath(f);
    if (
      ![...(project.read ?? []), ...(project.write ?? [])].includes(f) ||
      layers.some((p) => p.read && p !== project && !p.read.includes(f))
    )
      throw Error('read outside policy');
  }
  for (const f of b.files) {
    const lower = f.toLowerCase();
    if (
      !project.write?.includes(f) ||
      layers.some((p) => p.write && !p.write.includes(f)) ||
      /(^|\/)(tests?|eval|benchmarks?|test[_.-].*|bench[_.-].*|.*\.(?:spec|test)\..*|package(-lock)?\.json|.*config\..*|agents\.md|claude\.md|.*\.(?:cmd|bat|ps1))($|\/)/i.test(
        f,
      ) ||
      layers.some((p) =>
        p.protected?.some((v) => {
          const pattern = v.toLowerCase().replaceAll('\\', '/');
          return matchesGlob(lower, pattern) || lower.startsWith(pattern + '/');
        }),
      )
    )
      throw Error('protected or unauthorized file');
  }
  for (const v of b.sources) {
    if (!project.sources?.includes(publicUrl(v)) || layers.some((p) => p.sources && !p.sources.includes(v)))
      throw Error('source outside policy');
  }
  const cap = (key: 'maxCalls' | 'maxRounds' | 'minutes' | 'maxUsage', max: number) =>
    Math.min(max, ...layers.map((p) => p[key] ?? max));
  const providers = (['codex', 'claude'] as const).filter((provider) =>
    layers.every((p) => !p.providers || p.providers.includes(provider)),
  );
  if (!providers.length) throw Error('no allowed provider');
  const complex =
    b.risk !== 'routine' ||
    route !== 'execute' ||
    b.files.length > 1 ||
    b.checks.some((c) => c.kind !== 'equals') ||
    /optimi|performance|benchmark|accuracy|security|machine learning|\bml\b|tối ưu|hiệu năng|bảo mật/i.test(
      b.objective,
    );
  return {
    route,
    providers,
    review: complex,
    approval: layers.some((p) => p.approval),
    maxCalls: cap('maxCalls', 12),
    maxRounds: cap('maxRounds', 6),
    minutes: cap('minutes', 60),
    maxUsage: cap('maxUsage', 80),
    digest: hash(layers),
  };
}
export type Rights = ReturnType<typeof authorize>;
export function chooseProvider(rights: Rights, b: Brief, role: Role) {
  // Claude currently cannot attest the billing source before the first token.
  const requested = b.prefer[role];
  if (requested && !rights.providers.includes(requested)) throw Error('provider outside policy');
  if (rights.providers.includes('codex')) return 'codex';
  throw Error('Claude paused: no pre-inference subscription and overage attestation');
}
