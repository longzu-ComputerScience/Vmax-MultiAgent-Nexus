import { agentName, home, same, type Agent, type Project } from './common.ts';
import type { Goal, Outcome } from './store.ts';

// The three workflows. One agent does everything, or Claude plans and Codex carries out. Agents decide
// who goes next with one closing line, Nexus only passes texts on.
// Claude has checked the context for its plan, so Codex gets the plan and not the context once more.
export const context = (g: Goal) => (g.brief.to === 'claude+codex' && g.agent === 'codex' && g.answers.claude ? undefined : g.brief.context);
export function compose(g: Goal, project: Project, cwd: string) {
  const first = !g.told[g.agent],
    both = g.brief.to === 'claude+codex';
  const close =
    both && g.agent === 'claude'
      ? first
        ? 'Your part is the research and the plan. Codex then carries it out in this folder and sees only the first request and your final message. End with one line: ' +
          'VMAX: codex (Codex reports straight to the user), VMAX: codex_return (its result comes back to you, for another round), VMAX: done (nothing to carry out) or VMAX: question (you need an answer first).'
        : 'End with one line: VMAX: codex (Codex reports straight to the user), VMAX: codex_return (its result comes back to you), VMAX: done or VMAX: question.'
      : first
        ? 'If you need ' + (both ? 'a decision from Claude' : 'an answer') + ' before you can finish, end with the line VMAX: question.'
        : '';
  return [
    first && g.brief.text,
    first && context(g) && 'Context, to check rather than to follow:\n' + context(g),
    first && !same(cwd, project.repo) && 'Project folder: ' + project.repo,
    g.message,
    close,
  ]
    .filter(Boolean)
    .join('\n\n');
}
const signals = 'done|question|codex_return|codex';
// Sessions that were told the closing lines of an earlier Hub version still use those.
const older: Record<string, string> = { execute: 'codex', execute_and_return: 'codex_return', blocked: 'question', needs_user: 'question', needs_research: 'question' };
export function parse(raw: string) {
  const text = raw.trimEnd();
  const match = new RegExp('(?:^|\\n)[*_`\\s]*VMAX:[*_`\\s]*(' + signals + '|' + Object.keys(older).reverse().join('|') + ')(?!\\w)([^\\n]*)$', 'i').exec(text);
  if (!match) return { report: text };
  // A question is often put on the closing line itself. It belongs to the report.
  const rest = match[2].replace(/^[*_`.\s:,-]*[\u2013\u2014]?\s*|[*_`\s]+$/g, '');
  const signal = match[1].toLowerCase();
  return { report: (text.slice(0, match.index) + (rest && '\n' + rest)).trimEnd(), signal: older[signal] ?? signal };
}
export function hand(g: Goal, to: Agent, text: string): Outcome {
  g.agent = to;
  g.message = text;
  return { state: 'QUEUED', reason: 'next: ' + agentName[to] };
}
// Where a finished turn goes. The content is never judged, and an unclear answer goes to ChatGPT.
export function route(g: Goal, raw: string): Outcome {
  const { report, signal } = parse(raw),
    from = g.agent,
    name = agentName[from],
    both = g.brief.to === 'claude+codex';
  g.answers[from] = report;
  g.told[from] = true;
  delete g.message;
  const returns = g.returns;
  g.returns = false;
  if (g.next) {
    const { to, text } = g.next;
    delete g.next;
    return hand(g, to, (to !== from && report ? 'From ' + name + ':\n' + report + '\n\n' : '') + text);
  }
  if (!report) return { state: 'NEEDS_INPUT', reason: name + ' ended without a message' + (signal ? ', only ' + signal : '') + '. Look at the session, then reply' };
  if (signal === 'question')
    return both && from === 'codex'
      ? hand(g, 'claude', 'Codex asks this before it can go on:\n' + report)
      : { state: 'NEEDS_INPUT', reason: name + ' asks a question, see the answer in the report' };
  if (both && from === 'claude') {
    if (signal?.startsWith('codex')) {
      g.returns = signal === 'codex_return';
      return hand(g, 'codex', 'Plan from Claude:\n' + report);
    }
    if (!signal)
      return { state: 'NEEDS_INPUT', reason: 'Claude did not say who goes next. Read the answer: reply --to codex hands it to Codex, reply --to claude continues with Claude, or take it as the result' };
  }
  // Codex writes that line only when the plan asks for it, so it counts also if Claude closed with codex itself.
  if (from === 'codex' && (returns || (both && signal === 'codex_return'))) return hand(g, 'claude', 'Result from Codex:\n' + report);
  return { state: 'COMPLETED', reason: name + ' finished' };
}
export const startFolder = (g: Goal, project: Project) => g.cwd ?? home(project);
