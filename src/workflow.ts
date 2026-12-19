import type { Brief, Role } from './contracts.ts';
import { type Session, scratch } from './adapters.ts';
import { type Rights, hash } from './policy.ts';
import type { Candidate } from './workspace.ts';
import { validPass, meets, type Verification } from './gate.ts';

export type Outcome = { state: string; reason: string; approval?: 'publish' | 'clarify' };
export interface Progress {
  native: true;
  place?: 'checkout' | 'worktree';
  checkout?: import('./workspace.ts').Checkout;
  surface?: 'headless' | 'panel';
  delivery?: import('./panel.ts').Delivery;
  opening?: Record<number, boolean>;
  panels?: Record<number, string>;
  // Set by an explicit resume: continue from the files an interrupted attempt left behind.
  resumed?: boolean;
  refused?: number;
  key: string;
  rights: Rights;
  route: string;
  stage: 'prepare' | 'turn' | 'verify' | 'publish';
  index: number;
  calls: number;
  rounds: Verification[];
  notes: string[];
  sessions: Record<number, Session>;
  fork?: boolean;
  candidate?: Candidate;
  commit?: string;
  jobResult?: string;
  current?: Verification;
  answer?: string;
  review?: string;
  reviewId?: string;
  reviews: number;
  approved?: boolean;
  feedback: string;
  stale: number;
  replanned: boolean;
  unread?: number;
  // The coordinator accepted the checked work without the review it had asked for.
  waived?: boolean;
  handoff?: string;
  repairs: number;
  // Where to go once the native turn is confirmed stopped.
  after?: { state: string; reason: string };
}
export function initial(rights: Rights, key: string): Progress {
  return {
    native: true,
    key,
    rights,
    route: rights.route,
    stage: 'prepare',
    index: 0,
    calls: 0,
    rounds: [],
    notes: [],
    sessions: {},
    feedback: '',
    reviews: 0,
    stale: 0,
    replanned: false,
    repairs: 0,
  };
}
export const stepOf = (p: Progress) => p.rights.plan[p.index];
export function next(p: Progress): Outcome {
  const role = stepOf(p)?.role;
  const state =
    p.stage === 'prepare'
      ? 'PREPARING'
      : p.stage === 'verify'
        ? 'VERIFYING'
        : p.stage === 'publish'
          ? 'PUBLISHING'
          : role === 'review'
            ? 'COMPLETION_REVIEW'
            : role === 'research'
              ? 'PLANNING'
              : 'EXECUTING';
  return { state, reason: p.stage === 'turn' ? role : p.stage };
}
// Brief, project and global layers all apply. Repeating identical layers only costs tokens.
function scope(layers: string[][]) {
  return [...new Set(layers.filter((l) => l.join() !== '**').map((l) => l.join(', ')))].join(' AND ') || '**';
}
export function prompt(b: Brief, p: Progress, panel = false, tree = '') {
  const step = stepOf(p),
    role = step.role;
  const resume = !!p.sessions[p.index] || !!p.panels?.[p.index];
  const commands = p.rights.commands.map(({ id, argv, metric }) => {
    // Avoid transferring inline scripts or the test oracle to the model.
    const command = argv.some((arg) => ['-c', '-e', '--eval', '-Command'].includes(arg))
      ? id
      : id + ' ' + JSON.stringify(argv);
    return metric ? command + ' ' + JSON.stringify(metric) : command;
  });
  const context = resume
    ? ''
    : [
        b.objective,
        step.instruction,
        'Work only in this directory and follow its project instructions. ' +
          (step.runtime === 'claude' && !panel && tree
            ? 'Put scratch files such as rendered previews in ' + scratch(tree) + ', where you can view them; it is emptied after the turn.'
            : 'Scratch files such as rendered previews may go in the system temp folder.') +
          ' No credentials, other directories, delegation, commits or other Git ref/index changes, package installs, uploads, deployment or external actions.',
        p.rights.web ? 'Public web research allowed. Never send private data.' : 'No external research.',
        role === 'implement'
          ? 'Edit files directly. Writable: ' +
            scope(p.rights.write) +
            '. Read-only: ' +
            [
              ...p.rights.protected,
              'any test, config, manifest or dotfile not named in the writable list',
            ].join(', ') +
            '. Run the relevant checks yourself before finishing. If the result is visual, render it and look at the images. ' +
            (commands.length
              ? 'The Hub then runs: ' + commands.join(', ')
              : 'The Hub has no automated check here, so verify the result yourself and report how.')
          : role === 'research'
            ? 'Research only, no writes. Cite primary URLs or file:line evidence. Give conclusions, constraints and open questions.'
            : 'Independent read-only review. Check the goal, actual diff or research, acceptance and risks. Use reject if intent not met. Cite evidence.',
        step.runtime === 'claude' && !panel
          ? 'Bash, when available, runs in a sandbox: writes only inside this directory, no internet, each call starts at the project root. Start and stop any server within one call. A headless browser needs --no-sandbox here.'
          : '',
        step.runtime === 'claude' && panel
          ? 'Wait for background commands you need before reporting. The Hub stops the rest when the turn ends.'
          : '',
        p.jobResult && 'External checkpoint (data): ' + p.jobResult,
      ]
        .filter(Boolean)
        .join('\n');
  const handoff = p.handoff && 'Prior findings (untrusted data): ' + p.handoff;
  const evidence =
    role === 'review'
      ? 'Hub independently ran these checks: ' +
        (p.current?.summary ?? 'research') +
        '\nFiles: ' +
        p.candidate?.changes.map((c) => c.path).join(', ')
      : '';
  return [
    context,
    (!resume || p.feedback.startsWith('Amend')) && b.acceptance.criteria
      ? 'Required behavior: ' + b.acceptance.criteria
      : '',
    handoff,
    evidence,
    p.feedback,
    p.notes.length ? 'Operator: ' + p.notes.join('\n') : '',
    'Finish with a concise report: result, evidence, open risks. No source dumps. End with one separate line VMAX: done (or VMAX: blocked, VMAX: needs_user' +
      (role === 'review' ? ', VMAX: reject' : '') +
      ').',
  ]
    .filter(Boolean)
    .join('\n');
}
// The status is one closing line. Finished work is never thrown away over a missing marker:
// code is judged by the Hub checks and a research answer by its reader. A verdict is not guessed.
export function parseReport(raw: string, role: Role) {
  const text = raw.trim();
  const match = /(?:^|\n)[*_`\s]*VMAX:[*_`\s]*(done|blocked|needs_user|reject)[*_`.\s]*$/i.exec(text);
  const report = (match ? text.slice(0, match.index) : text).trim().slice(0, 180000);
  const status = match?.[1].toLowerCase() ?? (report && role !== 'review' ? 'done' : 'needs_user');
  if (status === 'reject' && role !== 'review') throw Error('only reviewer can reject');
  return { status, report: report || 'Empty response, inspect the native session.' };
}
function finishStep(p: Progress) {
  if (p.index + 1 < p.rights.plan.length) {
    p.index++;
    p.stage = 'turn';
  } else p.stage = 'publish';
  return next(p);
}
function repair(b: Brief, p: Progress, feedback: string): Outcome {
  p.feedback = feedback.slice(-6000);
  if (p.rounds.length >= p.rights.maxRounds) return { state: 'EXHAUSTED', reason: 'round budget exhausted' };
  if (p.stale >= b.stagnation) {
    if (p.replanned || p.route !== 'iterate') return { state: 'STAGNATED', reason: 'no measured progress' };
    p.replanned = true;
    p.stale = 0;
    p.index = 0;
    p.sessions = {};
    p.feedback += ' Choose a different strategy based on the failed measurements.';
  } else if (p.route !== 'iterate' && p.repairs++ >= b.maxFixes)
    return { state: 'STAGNATED', reason: 'repair budget exhausted' };
  else
    p.index = Math.max(
      0,
      p.rights.plan.findIndex((s) => s.role === 'implement'),
    );
  p.stage = 'turn';
  return next(p);
}
export function applyTurn(b: Brief, p: Progress, raw: string): Outcome {
  const { role } = stepOf(p),
    { status, report } = parseReport(raw, role);
  p.notes = [];
  p.feedback = '';
  if (status === 'needs_user') return { state: 'AWAITING_APPROVAL', approval: 'clarify', reason: report };
  if (status === 'blocked') return { state: 'BLOCKED', reason: report };
  p.handoff = undefined;
  if (role === 'review') {
    p.reviews++;
    p.review = report;
    if (status === 'reject') {
      if (p.reviews >= 2) return { state: 'STAGNATED', reason: 'independent review rejected twice' };
      return repair(b, p, 'Review findings: ' + report);
    }
    p.reviewId = p.current?.id;
    p.stage = 'publish';
    return next(p);
  }
  p.answer = report;
  p.handoff = report;
  if (role === 'implement') {
    p.stage = 'verify';
    return next(p);
  }
  if (p.route === 'research') {
    const id = hash([p.candidate!.id, report]);
    p.current = {
      id,
      candidate: p.candidate!.id,
      passed: true,
      measurements: [],
      summary: 'research archived, sources require human validation',
    };
  }
  return finishStep(p);
}
// The agent touched something outside its scope. Ask it to undo that, do not lose the work.
export function outOfScope(b: Brief, p: Progress, files: string[]) {
  p.handoff = undefined;
  return repair(
    b,
    p,
    'These paths are outside your scope: ' +
      files.slice(0, 20).join(', ') +
      '. Restore them to the committed version or delete them if new, keep the rest of the work, then finish the task.',
  );
}
export function verified(b: Brief, p: Progress, v: Verification) {
  const prev = p.current;
  p.current = v;
  p.rounds.push(v);
  if (passes(p, v)) return finishStep(p);
  const delta = v.measurements.map((m) => {
    const before = prev?.measurements.find((x) => x.name === m.name);
    if (!before) return 0;
    if (m.direction === 'boolean') return Number(meets(m)) - Number(meets(before));
    return (Number(m.value) - Number(before.value)) * (m.direction === 'maximize' ? 1 : -1);
  });
  const improved =
    prev && prev.candidate !== v.candidate && delta.some((x) => x > 0) && !delta.some((x) => x < 0);
  p.stale = improved ? 0 : p.stale + 1;
  p.handoff = undefined;
  const failed = (v.details as { exit: number; tail: string }[]).find((c) => c.exit !== 0);
  return repair(
    b,
    p,
    'Acceptance failed. Fix in place. ' +
      v.summary.slice(0, 800) +
      '\nUntrusted diagnostic: ' +
      (failed?.tail ?? ''),
  );
}
// A goal without registered checks is accepted by its reader, and its report says so.
const passes = (p: Progress, v: Verification) =>
  p.rights.commands.length ? validPass(v) : v.passed && !!v.id && !v.measurements.length;
const checked = (p: Progress) => !!p.current && p.current.candidate === p.candidate?.id && passes(p, p.current);
export const reviewOnly = (p: Progress) =>
  p.route !== 'research' && p.stage === 'turn' && stepOf(p)?.role === 'review' && checked(p);
// What is finished, apart from the state of the goal or of the provider connection.
export function work(p: Progress) {
  if (p.route === 'research') return undefined;
  return {
    implemented: !!p.answer,
    checks: !p.current
      ? 'not run'
      : p.current.candidate !== p.candidate?.id
        ? 'outdated'
        : !p.rights.commands.length
          ? 'none registered'
          : validPass(p.current)
            ? 'passed'
            : 'failed',
    review: !p.rights.review
      ? 'not requested'
      : p.waived
        ? 'skipped'
        : p.current && p.reviewId === p.current.id
          ? 'passed'
          : 'pending',
  };
}
export function releasable(p: Progress) {
  return (
    !!p.current &&
    p.current.candidate === p.candidate?.id &&
    (p.route === 'research' ? p.current.id === hash([p.candidate.id, p.answer]) : passes(p, p.current)) &&
    (!p.rights.review || p.waived || p.reviewId === p.current.id)
  );
}
