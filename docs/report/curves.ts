// Chart data computed by the plugin's own cost model (src/cost.ts), so the report shows what the router computes.
import { estimateCall, estimateSwitch, steadyStateCall } from "../../src/cost.ts";
import type { ModelInfo } from "../../src/types.ts";
const SONNET: ModelInfo = { key: "anthropic/claude-sonnet-5-5", provider: "anthropic", prices: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 }, cacheTtlSec: 300, effortChangeKeepsCache: false, writePremium: true };
const HAIKU: ModelInfo = { key: "anthropic/claude-haiku-5-5", provider: "anthropic", prices: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, tiers: [{ inputTokensAbove: 100000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 }] }, cacheTtlSec: 300, effortChangeKeepsCache: false, writePremium: true };
const FIFTH: ModelInfo = { key: "fifth", provider: "x", prices: { input: 0.4, output: 2, cacheRead: 0.02, cacheWrite: 0.5 }, cacheTtlSec: 300, effortChangeKeepsCache: false, writePremium: true };
const now = 1e12;
const warm = (p: number) => ({ lastCallAt: now - 10_000, cachedPrefixTokens: p });
// (a) next-call cost vs prefix size: stay warm on Sonnet, switch to a 1/5-price model, stay after cache expired
const prefix = [];
for (let p = 0; p <= 200_000; p += 10_000) {
  prefix.push({ p, stayWarm: estimateCall(SONNET, warm(p), p, 0, now).costUsd, switchFifth: estimateCall(FIFTH, undefined, p, 0, now).costUsd, switchHaiku: estimateCall(HAIKU, undefined, p, 0, now).costUsd, stayCold: estimateCall(SONNET, undefined, p, 0, now).costUsd });
}
// (b) cumulative cost of the next N calls from a 60k warm prefix, growth 2k/call, 400 output tokens
const growth = 2000, out = 400, P0 = 60_000;
const cum = [{ n: 0, stay: 0, sw: 0 }];
let s = 0, w = 0;
for (let n = 1; n <= 10; n++) {
  const P = P0 + (n - 1) * growth;
  s += n === 1 ? estimateCall(SONNET, warm(P0), P0, out, now).costUsd : steadyStateCall(SONNET, P - growth, growth, out);
  w += n === 1 ? estimateCall(FIFTH, undefined, P0, out, now).costUsd : steadyStateCall(FIFTH, P - growth, growth, out);
  cum.push({ n, stay: s, sw: w });
}
const ex = estimateSwitch({ current: SONNET, currentState: warm(60000), target: FIFTH, targetState: undefined, promptTokens: 60000, outputTokens: out, growthPerCall: growth, now });
console.log(JSON.stringify({ prefix, cum, example: ex }));
