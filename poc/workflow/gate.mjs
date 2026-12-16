// Use the archived decision gate in legacy fixture tests (Node 24 native TypeScript).
export * from './legacy.ts';
import { assessRound as assessVerified } from './legacy.ts';

// Archived loops used a single Hub score. Only a bound measurement can
// authorize progress, but the trend is still useful to inspect old evidence.
export function assessRound(input) {
  const result = assessVerified(input);
  const { verifyBefore: before, verifyAfter: after, objective } = input;
  if (after?.measurements || !Number.isFinite(before?.score) || !Number.isFinite(after?.score)) return result;
  const direction = objective?.direction ?? after.direction ?? 'minimize';
  const delta = after.score - before.score;
  result.objectiveImproved = direction === 'maximize' ? delta > 0 : direction === 'minimize' && delta < 0;
  return result;
}
