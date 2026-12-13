// Handoff contracts between roles. Strict JSON Schema (all properties required, no extras) so that
// Codex --output-schema and Claude --json-schema can both enforce them.
// A schema only proves shape; content quality is judged by the gate (deterministic) and by the next role.

const str = { type: 'string' };
const obj = (properties) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const arr = (items) => ({ type: 'array', items });

// Agent A: research decision + an experiment batch with pre-registered decision rules.
export const researchPlan = obj({
  decision: { type: 'string', enum: ['continue', 'complete', 'stop_no_viable_direction', 'needs_user'] },
  rationale: str,                       // why this decision, citing evidence refs
  uncertainty: str,                     // what is unknown that this round should resolve
  evidence_used: arr(obj({ ref: str, claim: str })), // ref = ledger experiment id, file path or URL
  batch: arr(obj({
    id: str,
    hypothesis: str,
    change: str,                        // what B should change or run
    metric: str,                        // what to measure
    decision_rule: str,                 // pre-registered: which outcome leads to which next step
    est_cost: { type: 'string', enum: ['low', 'medium', 'high'] },
    info_value: str,                    // why the result is worth its cost
  })),
  b_autonomy: str,                      // implementation details B may decide without asking A
  verdicts: arr(obj({ experiment_id: str, verdict: { type: 'string', enum: ['confirmed', 'refuted', 'inconclusive'] }, reason: str })),
});

// Agent B: what was actually done and observed. Claims are checked by the Hub where possible.
export const executionReport = obj({
  experiments: arr(obj({
    id: str,
    status: { type: 'string', enum: ['done', 'failed', 'skipped'] },
    what_was_done: str,
    commands_run: arr(str),
    metrics: arr(obj({ name: str, value: { type: 'number' }, unit: str })),
    artifacts: arr(obj({ path: str, description: str })), // path relative to the worktree; free text goes in description
    // (a live run put descriptions inside plain path strings and the Hub's existence check failed)
    deviation: str,                     // differences from the plan and why ('' if none)
  })),
  observations: str,
  blockers: str,                        // '' if none
});
