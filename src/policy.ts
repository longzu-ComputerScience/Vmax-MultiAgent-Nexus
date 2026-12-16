import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, isAbsolute, matchesGlob } from 'node:path';
import { restrictions, type Brief, type Policy, type Provider } from './contracts.ts';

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
  if (/(?:^|[\\/])(?:\.codex|\.claude|\.aws|\.ssh|\.gnupg|\.azure)(?:[\\/]|$)/i.test(value))
    throw Error('private settings directory is outside Hub scope');
  if (!isAbsolute(value) || (process.platform === 'win32' && !/^[a-z]:[\\/][^:]*$/i.test(value)))
    throw Error('local absolute path required');
  return value;
}
export function safePath(path: string) {
  const skill = /^(?:\.claude|\.codex)\/skills\//i.test(path);
  for (const part of path.split('/')) {
    if (skill && (part === '.claude' || part === '.codex') && path.startsWith(part + '/')) continue;
    if (
      !/^[.a-zA-Z0-9_][a-zA-Z0-9_. -]*$/.test(part) ||
      /^(?:\.git|\.env.*|\.ssh|\.aws|\.npmrc|\.pypirc|\.netrc|\.mcp\.json|\.gitmodules|\.gitconfig|\.codex|\.claude)$/i.test(
        part,
      ) ||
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
export function globalPolicy(home: string) {
  const p = join(home, 'policy.json');
  return restrictions.parse(existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : {});
}

export function pattern(path: string) {
  if (path === '**') return path;
  safePath(path.endsWith('/**') ? path.slice(0, -3) : path);
  return path;
}
function matches(file: string, paths: string[]) {
  const path = file.toLowerCase();
  return paths.some(
    (v) =>
      matchesGlob(path, v.toLowerCase()) ||
      (v.endsWith('/**') && path.startsWith(v.slice(0, -2).toLowerCase())),
  );
}
export function writable(path: string, r: Rights) {
  safePath(path);
  if (
    !r.write.every((list) => matches(path, list)) ||
    /(^|\/)(tests?|eval|benchmarks?|test[_.-].*|bench[_.-].*|.*\.(?:spec|test)\..*|package(-lock)?\.json|.*config\..*|agents\.md|claude\.md|.*\.(?:cmd|bat|ps1)|\..*)($|\/)/i.test(
      path,
    ) ||
    r.protected.some((v) => matches(path, [v]) || path.toLowerCase().startsWith(v.toLowerCase() + '/'))
  )
    throw Error('protected or unauthorized file ' + path);
}
export function authorize(global: Policy, project: Policy, b: Brief) {
  const layers = [global, project, b.policy];
  if (global.checks || global.tools) throw Error('checks and tools are project-only policy settings');
  if (!project.native || global.native === false || layers.some((p) => p.read || p.sources))
    throw Error(
      'native worktree needs explicit native:true project and no legacy read/source restrictions. Register a trusted project separately',
    );
  const cap = (key: 'maxCalls' | 'maxRounds' | 'minutes' | 'maxUsage', max: number) =>
    Math.min(max, ...layers.map((p) => p[key] ?? max));
  for (const dir of project.tools ?? [])
    if (realpathSync(dir) !== dir || !lstatSync(dir).isDirectory())
      throw Error('project tool directory changed');
  const web = project.web === true && layers.every((p) => p.web !== false);
  if (b.steps && b.route) throw Error('choose steps or route');
  const route = b.route ?? 'execute';
  const steps: NonNullable<Brief['steps']> =
    b.steps?.slice() ??
    (route === 'research'
      ? [{ role: 'research' }]
      : route === 'execute'
        ? [{ role: 'implement' }]
        : [{ role: 'research' }, { role: 'implement' }]);
  const review = b.review || b.risk === 'high' || steps.some((s) => s.role === 'review');
  if (review && !steps.some((s) => s.role === 'review')) steps.push({ role: 'review' });
  if (!/^(research,)?implement(,review)?$|^research(,review)?$/.test(steps.map((s) => s.role).join(',')))
    throw Error('steps must be ordered research, implement, review with no duplicates');
  const plan = steps.map((step) => {
    const runtime: Provider = step.runtime ?? b.runtime ?? 'codex';
    if (!layers.every((p) => !p.providers || p.providers.includes(runtime)))
      throw Error('provider outside policy');
    const model =
      step.model ??
      (runtime === (b.runtime ?? 'codex') ? b.model : undefined) ??
      (runtime === 'codex' ? 'gpt-6.2-sol' : 'claude-sonnet-5-5');
    const effort = step.effort ?? b.effort ?? 'medium';
    if (
      runtime === 'codex'
        ? !['gpt-6.2-sol', 'gpt-6-luna'].includes(model)
        : model !== 'claude-sonnet-5-5' || effort === 'xhigh'
    )
      throw Error('unsupported subscription model or effort');
    return { ...step, runtime, model, effort };
  });
  const research = !plan.some((s) => s.role === 'implement');
  const commands = b.acceptance.commands.map((id) => {
    if (!project.checks || !Object.hasOwn(project.checks, id))
      throw Error('unregistered acceptance command ' + id);
    return { id, ...project.checks[id] };
  });
  const files = b.files.length ? b.files : (project.write ?? []);
  if (research ? b.files.length || commands.length : !files.length || !commands.length)
    throw Error(
      'implementation needs write scope and registered acceptance.commands, research accepts neither',
    );
  files.forEach(pattern);
  const write = [
    files,
    project.write ?? [],
    ...[global, b.policy].flatMap((p) => (p.write ? [p.write] : [])),
  ];
  if (b.place === 'checkout' && !research && (!project.checkout || layers.some((p) => p.checkout === false)))
    throw Error('checkout permission required at project registration');
  if (b.panelSession && (b.surface === 'headless' || b.session === 'new'))
    throw Error('conflicting native session choice');
  if ((b.surface === 'panel' || b.panelSession) && (!project.panel || layers.some((p) => p.panel === false)))
    throw Error('native panel permission required at project registration');
  const rights = {
    plan,
    route: research
      ? 'research'
      : b.route === 'iterate'
        ? 'iterate'
        : plan[0].role === 'research'
          ? 'research_execute'
          : 'execute',
    web,
    review,
    commands,
    tools: project.tools ?? [],
    write,
    protected: [...layers.flatMap((p) => p.protected ?? []), ...b.acceptance.protected].map((v) =>
      v.replaceAll('\\', '/'),
    ),
    approval: layers.some((p) => p.approval),
    maxCalls: cap('maxCalls', 12),
    maxRounds: cap('maxRounds', 6),
    minutes: cap('minutes', 60),
    maxUsage: cap('maxUsage', 80),
    digest: hash(layers),
  };
  if (!research) for (const f of files) if (!f.includes('*')) writable(f, rights);
  if (b.session === 'fork' && plan[0].runtime !== 'codex') throw Error('only Codex supports fork');
  return rights;
}
export type Rights = ReturnType<typeof authorize>;
export type Step = Rights['plan'][number];
