import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, isAbsolute, matchesGlob, normalize } from 'node:path';
import { models, restrictions, type Brief, type Policy, type Provider, type Role } from './contracts.ts';

export function hash(data: unknown) {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}
export function redact(s: string) {
  return s.replace(
    /(?:sk-|gh[pousr]_|github_pat_|Bearer\s+)[\w./+=-]{6,}|(?:api[_-]?key|password|token|secret)["']?\s*[:=]\s*(?:"[^"\s]{6,}"|'[^'\s]{6,}'|[\w+/=-]{16,})|-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gi,
    '[redacted]',
  );
}
// Known credential formats only. Code such as "password: string" is ordinary source.
const credential =
  /\bsk-[A-Za-z0-9_-]{20,}|\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}|\bAKIA[0-9A-Z]{16}\b|\bAIza[0-9A-Za-z_-]{35}|\bxox[abprs]-[0-9A-Za-z-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/;
export function requireSafeText(s: string) {
  if (credential.test(s) || s.includes('\0')) throw Error('credential or binary input');
  return s;
}
export function hasCredential(s: string) {
  return credential.test(s);
}
export function localPath(value: string) {
  if (/(?:^|[\\/])(?:\.codex|\.claude|\.aws|\.ssh|\.gnupg|\.azure)(?:[\\/]|$)/i.test(value))
    throw Error('private settings directory is outside Hub scope');
  if (!isAbsolute(value) || (process.platform === 'win32' && !/^[a-z]:[\\/][^:]*$/i.test(value)))
    throw Error('local absolute path required');
  return value;
}
// Structure only. A repository may contain any ordinary name, including framework
// routes, Unicode and .env.example. Whether the Hub may change it is writable().
export function safePath(path: string) {
  for (const part of path.split('/'))
    if (
      !part ||
      /[\u0000-\u001f\\:*?"<>|]|[ .]$/.test(part) ||
      /^(?:\.git|con|nul|prn|aux|com\d|lpt\d)(?:\.|$)/i.test(part) ||
      /^\.?git~\d+$/i.test(part)
    )
      throw Error('unsafe path ' + path.slice(0, 120));
  return path;
}
// Never written by a Goal, whatever the project grants.
const sensitive =
  /(^|\/)(\.env(?!\.(?:example|sample|template)$)[^/]*|\.ssh|\.aws|\.npmrc|\.pypirc|\.netrc|\.mcp\.json|\.git(?:modules|config|attributes)|\.codex|\.claude|node_modules|kaggle\.json|auth\.json|[^/]*\.(?:pem|key|pfx)|id_rsa[^/]*|credentials(?:\.[^/]*)?|secrets?(?:\.(?:json|ya?ml|toml|txt|ini))?|hub\.db)(\/|$)/i;
export const isSensitive = (path: string) => sensitive.test(path);
// Written only when a project pattern names them, for example tests/** or package.json.
const guarded =
  /(^|\/)(tests?|__tests__|specs?|eval|benchmarks?|test[_.-][^/]*|bench[_.-][^/]*|[^/]*[._](?:spec|test)\.[^/]*|package(-lock)?\.json|[^/]*config\.[^/]*|agents\.md|claude\.md|[^/]*\.(?:cmd|bat|ps1)|\.[^/]*)(\/|$)/i;
// Windows paths differ in letter case, slashes and the long path prefix without being different.
export const same = (a: string, b: string) =>
  normalize(a.replace(/^\\\\\?\\/, '')).toLowerCase() === normalize(b.replace(/^\\\\\?\\/, '')).toLowerCase();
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
  safePath(path.replaceAll('**', '_').replaceAll('*', '_'));
  return path;
}
function matches(file: string, paths: string[]) {
  const path = file.toLowerCase();
  return paths.some((raw) => {
    const v = raw.toLowerCase();
    // Literal and directory forms first: [id] and (group) are names, not globs.
    return (
      v === '**' ||
      v === path ||
      (v.endsWith('/**') && path.startsWith(v.slice(0, -2))) ||
      (v.includes('*') && matchesGlob(path, v.replace(/[[\](){}!+@?]/g, '\\$&')))
    );
  });
}
export function writable(path: string, r: Rights) {
  safePath(path);
  if (
    !r.write.every((list) => matches(path, list)) ||
    sensitive.test(path) ||
    (guarded.test(path) && !matches(path, r.write[1].filter((v) => guarded.test(v)))) ||
    r.protected.some((v) => matches(path, [v]) || path.toLowerCase().startsWith(v.toLowerCase() + '/'))
  )
    throw Error('protected or unauthorized file ' + path);
}
type Planned = {
  role: Role;
  runtime: Provider;
  model: string;
  effort: 'low' | 'medium' | 'high' | 'xhigh';
  instruction?: string;
  keep?: { model: boolean; effort: boolean };
};
export function authorize(global: Policy, project: Policy, b: Brief) {
  const layers = [global, project, b.policy];
  if (global.checks || global.tools || global.workspace || global.folders)
    throw Error('checks, tools, workspace and folders are project-only policy settings');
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
  // Review runs only when asked for. The coordinator judges the evidence otherwise.
  const review = b.review || steps.some((s) => s.role === 'review');
  if (review && !steps.some((s) => s.role === 'review')) steps.push({ role: 'review' });
  if (!/^(research,)?implement(,review)?$|^research(,review)?$/.test(steps.map((s) => s.role).join(',')))
    throw Error('steps must be ordered research, implement, review with no duplicates');
  const plan = steps.map((step) => {
    const runtime: Provider = step.runtime ?? b.runtime ?? 'codex';
    if (!layers.every((p) => !p.providers || p.providers.includes(runtime)))
      throw Error('provider outside policy');
    const asked = step.model ?? (runtime === (b.runtime ?? 'codex') ? b.model : undefined);
    const model = asked ?? models[runtime][0];
    if (!models[runtime].includes(model))
      throw Error('unsupported subscription model, use ' + models[runtime].join(', '));
    // An open session keeps the model and effort the user chose unless the brief names one.
    const keep = { model: !asked, effort: !(step.effort ?? b.effort) };
    return { ...step, runtime, model, effort: step.effort ?? b.effort ?? 'medium', keep } as Planned;
  });
  const research = !plan.some((s) => s.role === 'implement');
  const commands = b.acceptance.commands.map((id) => {
    if (!project.checks || !Object.hasOwn(project.checks, id))
      throw Error('unregistered acceptance command ' + id);
    return { id, ...project.checks[id] };
  });
  const files = b.files.length ? b.files : (project.write ?? []);
  if (research ? b.files.length || commands.length : !files.length)
    throw Error('implementation needs write scope, research accepts neither files nor acceptance.commands');
  if (b.route === 'iterate' && !commands.length) throw Error('iterate needs registered acceptance.commands');
  files.forEach(pattern);
  const write = [
    files,
    project.write ?? [],
    ...[global, b.policy].flatMap((p) => (p.write ? [p.write] : [])),
  ];
  // Work happens in the user's own checkout. Isolation is a choice of the user, never a fallback.
  if (b.place !== 'worktree' && !research && (!project.checkout || layers.some((p) => p.checkout === false)))
    throw Error(
      'checkout permission missing: the project does not let agents edit the open repository. Ask the user, then project access with {"checkout":true}, or send place worktree if they want an isolated copy',
    );
  if (b.commit && research) throw Error('a research goal has nothing to commit');
  if (b.commit && layers.some((p) => p.commit === false)) throw Error('commit is not allowed by the project policy');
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
    maxUsage: cap('maxUsage', 100),
    digest: hash(layers),
  };
  if (!research) for (const f of files) if (!f.includes('*')) writable(f, rights);
  if (b.session === 'fork' && plan[0].runtime !== 'codex') throw Error('only Codex supports fork');
  return rights;
}
export type Rights = ReturnType<typeof authorize>;
// The default quota limit is not part of what an agent may do. A limit the user sets is in the
// digest. So goals from before 0.6.1, which stored 80, keep their session and evidence.
export const sameRights = (a: Rights, b: Rights) => hash({ ...a, maxUsage: 0 }) === hash({ ...b, maxUsage: 0 });
export type Step = Planned;
