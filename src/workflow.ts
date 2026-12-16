import { z } from 'zod';
import type { Brief, Role } from './contracts.ts';
import type { Session } from './adapters.ts';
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
  uncertain?: boolean;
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
  handoff?: string;
  repairs: number;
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
export function prompt(b: Brief, p: Progress, panel = false) {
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
        'Only use this working directory and trusted project instructions. No credentials, other directories, delegation, Git changes to index/refs, installs, uploads, deployment or external actions.',
        p.rights.web ? 'Public web research allowed. Never send private data.' : 'No external research.',
        role === 'implement'
          ? 'Edit files directly. Scope ' +
            JSON.stringify(p.rights.write) +
            ' (intersection). Protected ' +
            JSON.stringify(p.rights.protected) +
            '. Do not edit tests/configs or commit. Hub checks: ' +
            commands.join(', ')
          : role === 'research'
            ? 'Research only, no writes. Cite primary URLs or file:line evidence. Give conclusions, constraints and open questions.'
            : 'Independent read-only review. Check the goal, actual diff or research, acceptance and risks. Use reject if intent not met. Cite evidence.',
        step.runtime === 'claude' && !panel ? 'No shell. Hub runs checks.' : '',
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
    panel
      ? 'Give a natural, concise answer with evidence and open risks. End with one separate line VMAX: done (or VMAX: blocked, VMAX: needs_user' +
        (role === 'review' ? ', VMAX: reject' : '') +
        ').'
      : 'Return only JSON {"status":"done","report":"concise results, evidence, risks or open questions (aim under 3000 characters)"}. Other status values: blocked, needs_user' +
        (role === 'review' ? ', reject' : '') +
        '. No source dumps.',
  ]
    .filter(Boolean)
    .join('\n');
}
export function parseReport(raw: string, role: Role) {
  let entry;
  try {
    entry = JSON.parse(
      raw
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, ''),
    );
  } catch {
    throw Error('invalid final status JSON, see run report');
  }
  const parsed = z
    .strictObject({
      status: z.enum(['done', 'blocked', 'needs_user', 'reject']),
      report: z.string().trim().min(1).max(180000),
    })
    .parse(entry);
  if (parsed.status === 'reject' && role !== 'review') throw Error('only reviewer can reject');
  return parsed;
}
function finishStep(p: Progress) {
  if (p.index + 1 < p.rights.plan.length) {
    p.index++;
    p.stage = 'turn';
  } else p.stage = 'publish';
  return next(p);
}
function repair(b: Brief, p: Progress, feedback: string): Outcome {
  p.feedback = feedback.slice(-1450);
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
export function verified(b: Brief, p: Progress, v: Verification) {
  const prev = p.current;
  p.current = v;
  p.rounds.push(v);
  if (validPass(v)) return finishStep(p);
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
      v.summary.slice(0, 400) +
      '\nUntrusted diagnostic: ' +
      (failed?.tail ?? '').slice(-900),
  );
}
export function releasable(p: Progress) {
  return (
    !!p.current &&
    p.current.candidate === p.candidate?.id &&
    (p.route === 'research' ? p.current.id === hash([p.candidate.id, p.answer]) : validPass(p.current)) &&
    (!p.rights.review || p.reviewId === p.current.id)
  );
}
