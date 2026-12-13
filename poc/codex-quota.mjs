// Read Codex subscription auth type and quota without any inference (prototype of `hub quota`).
// Usage: node poc/codex-quota.mjs
import { startCodex } from './lib/codex-rpc.mjs';
const c = startCodex();
try {
  await c.init();
  const a = await c.call('account/read', {});
  const r = await c.call('account/rateLimits/read', {});
  const rl = r.rateLimits || {};
  console.log(JSON.stringify({
    authType: a.account?.type ?? null, planType: a.account?.planType ?? null,
    ordinaryUsageAllowed: r.ordinaryUsageAllowed ?? null,
    fiveHourUsedPercent: rl.primary?.usedPercent ?? null, weeklyUsedPercent: rl.secondary?.usedPercent ?? null,
    credits: rl.credits ?? null, rateLimitReachedType: rl.rateLimitReachedType ?? null,
    okToRun: a.account?.type === 'chatgpt' && r.ordinaryUsageAllowed === true && !rl.rateLimitReachedType,
  }));
} finally { c.close(); }
