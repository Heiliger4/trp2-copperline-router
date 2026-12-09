// Switch-cost model. Every switch is priced here BEFORE it happens.
//
// For one upcoming call with a prompt of P tokens on model m:
//   warm  = the provider still holds a prefix for m (time since m's last call < m's cache TTL,
//           and no compaction since)
//   C     = warm ? min(cachedPrefix(m), P) : 0          tokens billed at the cache-read price
//   U     = P - C                                       tokens billed at the cache-write price where the API
//                                                       reports writes (Anthropic), else at the input price
//   cost  = C·cacheRead + U·cacheWrite + O·output       (all per million tokens)
// A switch is worth it only if the extra cost now is earned back by cheaper calls afterwards:
//   payback = (switchNow - stayNow) / (stayPerCall - targetPerCall)    in calls

import type { CacheState, CallEstimate, ModelInfo, Prices, SwitchEstimate } from "./types.ts";

const M = 1_000_000;

export function pricesFor(p: Prices, promptTokens: number): Prices {
  if (!p.tiers || p.tiers.length === 0) return p;
  let chosen: Prices = p;
  let best = -1;
  for (const t of p.tiers) {
    if (promptTokens > t.inputTokensAbove && t.inputTokensAbove > best) {
      best = t.inputTokensAbove;
      chosen = { input: t.input, output: t.output, cacheRead: t.cacheRead, cacheWrite: t.cacheWrite };
    }
  }
  return chosen;
}

export function isWarm(state: CacheState | undefined, ttlSec: number, now: number): boolean {
  if (!state || state.lastCallAt == null || state.cachedPrefixTokens <= 0) return false;
  return now - state.lastCallAt < ttlSec * 1000;
}

export function estimateCall(
  model: ModelInfo,
  state: CacheState | undefined,
  promptTokens: number,
  outputTokens: number,
  now: number,
): CallEstimate {
  const warm = isWarm(state, model.cacheTtlSec, now);
  const cached = warm ? Math.min(state!.cachedPrefixTokens, promptTokens) : 0;
  const uncached = Math.max(0, promptTokens - cached);
  const p = pricesFor(model.prices, promptTokens);
  const writeRate = model.writePremium && p.cacheWrite > 0 ? p.cacheWrite : p.input;
  const cachedInput = (cached * p.cacheRead) / M;
  const uncachedInput = (uncached * writeRate) / M;
  const output = (outputTokens * p.output) / M;
  return {
    model: model.key,
    warm,
    cachedTokens: cached,
    uncachedTokens: uncached,
    outputTokens,
    costUsd: round6(cachedInput + uncachedInput + output),
    breakdown: { cachedInput: round6(cachedInput), uncachedInput: round6(uncachedInput), output: round6(output) },
  };
}

/** Cost of a typical later call once the model's cache is warm: prefix read + growth written + output. */
export function steadyStateCall(model: ModelInfo, prefix: number, growth: number, output: number): number {
  const p = pricesFor(model.prices, prefix + growth);
  const writeRate = model.writePremium && p.cacheWrite > 0 ? p.cacheWrite : p.input;
  return (prefix * p.cacheRead + growth * writeRate + output * p.output) / M;
}

export function estimateSwitch(args: {
  current: ModelInfo;
  currentState: CacheState | undefined;
  target: ModelInfo | null;
  targetState: CacheState | undefined;
  promptTokens: number;
  outputTokens: number;
  growthPerCall: number;
  now: number;
  /** Same model, effort change only: does the provider keep the cache? */
  effortOnly?: boolean;
}): SwitchEstimate {
  const stay = estimateCall(args.current, args.currentState, args.promptTokens, args.outputTokens, args.now);
  if (!args.target) {
    return { stay, switch: null, extraCostOfSwitchNowUsd: 0, perCallSavingAfterUsd: 0, paybackCalls: 0 };
  }
  // Effort-only change on the same model keeps the cache only where the provider says so.
  const targetState = args.effortOnly
    ? args.current.effortChangeKeepsCache
      ? args.currentState
      : undefined
    : args.targetState;
  const sw = estimateCall(args.target, targetState, args.promptTokens, args.outputTokens, args.now);
  const extra = round6(sw.costUsd - stay.costUsd);
  const after = args.promptTokens + args.growthPerCall;
  const saving = round6(
    steadyStateCall(args.current, after, args.growthPerCall, args.outputTokens) -
      steadyStateCall(args.target, after, args.growthPerCall, args.outputTokens),
  );
  let payback: number | null;
  if (extra <= 0) payback = 0;
  else if (saving > 0) payback = Math.round((extra / saving) * 10) / 10;
  else payback = null;
  return { stay, switch: sw, extraCostOfSwitchNowUsd: extra, perCallSavingAfterUsd: saving, paybackCalls: payback };
}

/** Update the per-model cache map from the usage the provider actually reported. */
export function recordUsage(
  map: Map<string, CacheState>,
  model: string,
  usage: { input: number; cacheRead: number; cacheWrite: number },
  at: number,
) {
  const prompt = (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
  map.set(model, { lastCallAt: at, cachedPrefixTokens: prompt });
}

/** Compaction rewrites the head of the prompt: every provider cache is now useless. */
export function resetAllCaches(map: Map<string, CacheState>) {
  for (const k of map.keys()) map.set(k, { lastCallAt: null, cachedPrefixTokens: 0 });
}

export function round6(x: number) {
  return Math.round(x * 1e6) / 1e6;
}

/** Cost in USD of usage under a model's prices (used for receipts and the pinned-A estimate). */
export function costOfUsage(
  prices: Prices,
  u: { input: number; output: number; cacheRead: number; cacheWrite: number },
): { cachedInput: number; uncachedInput: number; output: number; total: number } {
  const p = pricesFor(prices, u.input + u.cacheRead + u.cacheWrite);
  const cachedInput = (u.cacheRead * p.cacheRead) / M;
  const uncachedInput = (u.input * p.input + u.cacheWrite * (p.cacheWrite > 0 ? p.cacheWrite : p.input)) / M;
  const output = (u.output * p.output) / M;
  return { cachedInput, uncachedInput, output, total: cachedInput + uncachedInput + output };
}
