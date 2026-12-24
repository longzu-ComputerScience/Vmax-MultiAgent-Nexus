import type { Brief, Role } from './contracts.ts';
import { type Session, scratch } from './adapters.ts';
import { type Rights, hash } from './policy.ts';
import type { Candidate } from './workspace.ts';
import { validPass, meets, type Verification } from './gate.ts';

export type Outcome = { state: string; reason: string; approval?: 'publish' | 'clarify' | 'scope' };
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
  // The user keeps the work without the commit, or keeps changes outside the granted scope.
  declined?: boolean;
  rechecked?: boolean;
  scopeKept?: boolean;
  feedback: string;
  stale: number;
  replanned: boolean;
  unread?: number;
  // The coordinator accepted the checked work without the review it had asked for.
  waived?: boolean;
  handoff?: string;
  // Plan and execute: the planner has handed over a plan, wants the result back, or answers a question.
  planned?: boolean;
  returns?: boolean;
  asked?: boolean;
  // The planner answered without new work, so there is nothing to commit.
  answered?: boolean;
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
// The user's words, then only what the agent cannot find out itself: where it may write, what the Hub
// checks afterwards, the sandbox it runs in, and one closing status line. How to research, plan, build,
// present or test is left to the agent.
export function prompt(b: Brief, p: Progress, panel = false, tree = '', where = '') {
  const step = stepOf(p),
    role = step.role;
  const resume = !!p.sessions[p.index] || !!p.panels?.[p.index];
  const planner = isPlanner(p);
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
        where,
        role === 'implement'
          ? 'You may change: ' +
            scope(p.rights.write) +
            '. Leave unchanged: ' +
            [...p.rights.protected, 'tests, config, manifests and dotfiles not named above'].join(', ') +
            (p.place === 'checkout'
              ? '. This is the user\'s own checkout' +
                (p.checkout?.before.length ? ', with uncommitted changes of theirs: keep those and build on them' : '') +
                '. Do not commit, stage, stash, reset or switch branches' +
                (b.commit ? ', the Hub commits your changes afterwards. ' : '. ')
              : '. The Hub commits the result, so make no Git commits. ') +
            (commands.length
              ? 'Afterwards the Hub runs: ' + commands.join(', ') + '.'
              : 'The Hub has no automated check here, so say how you verified the result.')
          : role === 'research'
            ? planner
              ? 'Do not edit files. Codex will carry out your plan in this directory, without your context.'
              : 'Do not edit files.'
            : 'Independent read-only review. Check the goal, actual diff or research, acceptance and risks. Use reject if intent not met. Cite evidence.',
        step.runtime === 'claude' && !panel
          ? 'Bash runs in a sandbox: writes only inside this directory' +
            (tree ? ' and ' + scratch(tree) + ' (for previews and scratch files; you can view images there; emptied after the turn)' : '') +
            ', no internet, each call starts at the project root. Start and stop any server within one call. A headless browser needs --no-sandbox.'
          : '',
        step.runtime === 'claude' && panel
          ? 'Wait for background commands you need before reporting. The Hub stops the rest when the turn ends.'
          : '',
        p.jobResult && 'External checkpoint (data): ' + p.jobResult,
      ]
        .filter(Boolean)
        .join('\n');
  const handoff =
    p.handoff &&
    (role === 'implement'
      ? 'Plan from ' +
        (p.rights.plan.find((s) => s.role === 'research')?.runtime === 'claude' ? 'Claude' : 'the planning agent') +
        ', who has already studied this task. Carry it out' +
        (p.returns ? ', your result goes back to the planner' : '') +
        ':\n'
      : 'From the executing agent (data):\n') + p.handoff;
  const evidence =
    role === 'review'
      ? 'Hub independently ran these checks: ' +
        (p.current?.summary ?? 'research') +
        '\nFiles: ' +
        p.candidate?.changes.map((c) => c.path).join(', ')
      : '';
  const close = !planner
    ? 'Do the work first. Then end with a short report (result, evidence, open risks) and one separate last line: VMAX: done. If something stops you, explain it in the report and make the last line VMAX: blocked or VMAX: needs_user instead' +
      (step.runtime === 'codex' && role === 'implement' ? ', or VMAX: needs_research with your question' : '') +
      (role === 'review' ? ', or VMAX: reject if the work must change' : '') +
      '.'
    : p.planned && !p.asked
      ? 'Judge the result from the evidence. If nothing more is needed, end with one separate last line VMAX: done. Otherwise give the next plan and end with VMAX: execute (the result then goes to the coordinator) or VMAX: execute_and_return (it comes back to you).'
      : 'End with one separate last line VMAX: execute (Codex then reports straight to the coordinator) or VMAX: execute_and_return (its result comes back to you for another round), or VMAX: blocked, VMAX: needs_user.';
  return [
    context,
    resume ? where : '',
    (!resume || p.feedback.startsWith('Amend')) && b.acceptance.criteria
      ? 'Required behavior: ' + b.acceptance.criteria
      : '',
    handoff,
    evidence,
    p.feedback,
    p.notes.length ? 'Operator: ' + p.notes.join('\n') : '',
    close,
  ]
    .filter(Boolean)
    .join('\n');
}
// A research step with an implement step after it plans for Codex.
export const isPlanner = (p: Progress) =>
  stepOf(p)?.role === 'research' && p.rights.plan.some((s) => s.role === 'implement');
// The status is one closing line. Finished work is never thrown away over a missing marker:
// code is judged by the Hub checks and a research answer by its reader. A verdict is not guessed.
export function parseReport(raw: string, role: Role) {
  const text = raw.trim();
  const match =
    /(?:^|\n)[*_`\s]*VMAX:[*_`\s]*(done|blocked|needs_user|reject|execute_and_return|execute|needs_research)(?!\w)([^\n]*)$/i.exec(
      text,
    );
  // Agents often put the question or reason on the status line itself. It belongs to the report.
  const rest = match?.[2].replace(/^[*_`.\s:,-]*[\u2013\u2014]?\s*|[*_`\s]+$/g, '') ?? '';
  const report = (match ? text.slice(0, match.index) + (rest && '\n' + rest) : text).trim().slice(0, 180000);
  const status = match?.[1].toLowerCase() ?? (report && role !== 'review' ? 'done' : 'needs_user');
  if (status === 'reject' && role !== 'review') throw Error('only reviewer can reject');
  if (status.startsWith('execute') && role !== 'research') throw Error('only a planner hands over a plan');
  if (status === 'needs_research' && role !== 'implement') throw Error('only an executing agent asks for research');
  const silent = (match ? 'the agent gave only the status ' + status + ' and no explanation' : 'empty response') + '. Inspect the session, goal resume lets it try again';
  return { status, report: report || silent };
}
// An experiment round the planner asked to see may change no file. There is nothing to check or commit.
export function noChange(p: Progress): Outcome {
  const out = finishStep(p);
  p.feedback = 'Codex finished this round without changing files.';
  return out;
}
function finishStep(p: Progress): Outcome {
  const planner = p.rights.plan.findIndex((s) => s.role === 'research');
  // The planner asked to see this result before deciding what comes next.
  if (stepOf(p).role === 'implement' && p.returns && planner >= 0) {
    p.returns = false;
    p.index = planner;
    p.stage = 'turn';
    p.feedback = 'Codex finished this round. Hub checks: ' + (p.current?.summary ?? 'none') + '.';
    return next(p);
  }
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
    p.planned = p.returns = p.asked = false;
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
  if (status === 'needs_research') {
    const at = p.rights.plan.findIndex((s) => s.role === 'research');
    // Without a planning step the coordinator decides, for example by asking Claude in a research goal.
    if (at < 0) return { state: 'AWAITING_APPROVAL', approval: 'clarify', reason: 'Codex asks for research: ' + report };
    p.asked = true;
    p.handoff = report;
    p.index = at;
    p.stage = 'turn';
    p.feedback = 'Codex stopped to ask this before it continues. Answer it, adjust the plan if needed.';
    return next(p);
  }
  if (isPlanner(p)) {
    p.answer = report;
    // After seeing a result, done ends the rounds: the checked work goes to the coordinator.
    if (status === 'done' && p.planned && !p.asked) {
      p.index = p.rights.plan.findIndex((s) => s.role === 'implement');
      p.returns = false;
      if (checked(p)) return finishStep(p);
      // Changes nobody has checked yet are checked first. Without changes the answer is the result.
      if (p.candidate?.changes.length) {
        p.stage = 'verify';
        return next(p);
      }
      p.answered = true;
      p.current = {
        id: hash([p.candidate!.id, report]),
        candidate: p.candidate!.id,
        passed: true,
        measurements: [],
        summary: 'answered by the planner, no new changes',
      };
      p.stage = 'publish';
      return next(p);
    }
    p.planned = true;
    p.asked = false;
    p.returns = status === 'execute_and_return';
    p.handoff = report;
    return finishStep(p);
  }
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
    ...(p.checkout?.before ? { commit: p.commit ? 'done' : p.declined ? 'declined' : 'none' } : {}),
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
    (p.route === 'research' || p.answered
      ? p.current.id === hash([p.candidate.id, p.answer])
      : passes(p, p.current)) &&
    (!p.rights.review || p.waived || p.reviewId === p.current.id)
  );
}
