// End-of-task receipt and the pinned-A estimate. Pure functions over the assistant messages of a task.

import { costOfUsage, pricesFor } from "./cost.ts";
import type { ModelInfo } from "./types.ts";

export interface AssistantCall {
  provider: string;
  model: string;
  timestamp: number;
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number; cost?: { total?: number } };
  afterCompaction?: boolean; // first call after a compaction
}

export interface Receipt {
  kind: "copperline-receipt";
  task_id: string;
  session_id: string;
  routing: "on" | "off";
  policy_version: string;
  engine: string;
  calls: number;
  switches: number;
  model_mix: Array<{ model: string; calls: number; share_of_calls: number; cost_usd: number }>;
  tokens: { input_uncached: number; cache_read: number; cache_write: number; output: number };
  cost_usd: { cached_input: number; uncached_input: number; output: number; total: number; source: string };
  cache_hit_rate: number; // cache_read / (input + cache_read + cache_write)
  pinned_A_estimate: { model: string; cost_usd: number; label: string; method: string };
  subtasks: { count: number; cost_usd: number };
}

const r6 = (x: number) => Math.round(x * 1e6) / 1e6;

export function buildReceipt(args: {
  calls: AssistantCall[];
  priceOf: (key: string) => ModelInfo | undefined;
  pinned: ModelInfo | undefined;
  taskId: string;
  sessionId: string;
  routing: "on" | "off";
  policyVersion: string;
  engine: string;
  switches: number;
  subtaskCost: number;
  subtaskCount: number;
}): Receipt {
  const mix = new Map<string, { calls: number; cost: number }>();
  let tIn = 0,
    tCr = 0,
    tCw = 0,
    tOut = 0,
    cCached = 0,
    cUncached = 0,
    cOut = 0,
    reportedTotal = 0,
    allReported = true;
  for (const c of args.calls) {
    const key = `${c.provider}/${c.model}`;
    const u = c.usage;
    tIn += u.input;
    tCr += u.cacheRead;
    tCw += u.cacheWrite;
    tOut += u.output;
    const info = args.priceOf(key);
    const split = info ? costOfUsage(info.prices, u) : { cachedInput: 0, uncachedInput: 0, output: 0, total: 0 };
    cCached += split.cachedInput;
    cUncached += split.uncachedInput;
    cOut += split.output;
    const reported = u.cost?.total;
    if (typeof reported === "number") reportedTotal += reported;
    else allReported = false;
    const m = mix.get(key) ?? { calls: 0, cost: 0 };
    m.calls++;
    m.cost += typeof reported === "number" ? reported : split.total;
    mix.set(key, m);
  }
  const n = args.calls.length || 1;
  const promptAll = tIn + tCr + tCw;
  return {
    kind: "copperline-receipt",
    task_id: args.taskId,
    session_id: args.sessionId,
    routing: args.routing,
    policy_version: args.policyVersion,
    engine: args.engine,
    calls: args.calls.length,
    switches: args.switches,
    model_mix: [...mix.entries()].map(([model, v]) => ({ model, calls: v.calls, share_of_calls: r6(v.calls / n), cost_usd: r6(v.cost) })),
    tokens: { input_uncached: tIn, cache_read: tCr, cache_write: tCw, output: tOut },
    cost_usd: {
      cached_input: r6(cCached),
      uncached_input: r6(cUncached),
      output: r6(cOut),
      total: r6(allReported ? reportedTotal : cCached + cUncached + cOut),
      source: allReported ? "provider-reported usage × Pi catalogue prices (usage.cost.total)" : "reported tokens × Pi catalogue prices",
    },
    cache_hit_rate: promptAll ? r6(tCr / promptAll) : 0,
    pinned_A_estimate: estimatePinned(args.calls, args.pinned),
    subtasks: { count: args.subtaskCount, cost_usd: r6(args.subtaskCost) },
  };
}

/**
 * ESTIMATE of what the same token stream would have cost on configuration A's model with one warm cache.
 * Call i reads the previous call's whole prompt+output from cache if it came within A's cache lifetime
 * and no compaction happened in between; the rest is written. It assumes A would have produced the same
 * number of calls and tokens, which it would not: it is an estimate, never a measurement.
 */
export function estimatePinned(calls: AssistantCall[], pinned: ModelInfo | undefined) {
  if (!pinned) return { model: "unknown", cost_usd: 0, label: "ESTIMATE (pinned model not in catalogue)", method: "n/a" };
  let total = 0;
  let prevPrompt = 0,
    prevAt = -Infinity;
  for (const c of calls) {
    const T = c.usage.input + c.usage.cacheRead + c.usage.cacheWrite;
    const warm = !c.afterCompaction && c.timestamp - prevAt < pinned.cacheTtlSec * 1000;
    const cached = warm ? Math.min(prevPrompt, T) : 0;
    const p = pricesFor(pinned.prices, T);
    const write = p.cacheWrite > 0 ? p.cacheWrite : p.input;
    total += (cached * p.cacheRead + (T - cached) * write + c.usage.output * p.output) / 1e6;
    prevPrompt = T + c.usage.output;
    prevAt = c.timestamp;
  }
  return {
    model: pinned.key,
    cost_usd: r6(total),
    label: "ESTIMATE — same token stream re-priced on the pinned model; not a measured run",
    method: "warm-cache replay at pinned model prices (src/receipt.ts estimatePinned)",
  };
}

export function receiptText(r: Receipt): string {
  const pct = (x: number) => (x * 100).toFixed(1) + "%";
  const lines = [
    `── Copperline routing receipt · task ${r.task_id} ──`,
    `routing ${r.routing} · policy v${r.policy_version} · engine ${r.engine} · ${r.calls} calls · ${r.switches} switches`,
    `model mix: ${r.model_mix.map((m) => `${m.model} ${m.calls} calls ($${m.cost_usd.toFixed(4)})`).join(" | ")}`,
    `cost: $${r.cost_usd.total.toFixed(4)}  (cached in $${r.cost_usd.cached_input.toFixed(4)}, uncached in $${r.cost_usd.uncached_input.toFixed(4)}, out $${r.cost_usd.output.toFixed(4)})`,
    `cache hit rate: ${pct(r.cache_hit_rate)}`,
    `pinned to ${r.pinned_A_estimate.model}: ~$${r.pinned_A_estimate.cost_usd.toFixed(4)}  [${r.pinned_A_estimate.label}]`,
  ];
  if (r.subtasks.count) lines.push(`sub-tasks: ${r.subtasks.count} ($${r.subtasks.cost_usd.toFixed(4)})`);
  lines.push("turn routing off: /route off");
  return lines.join("\n");
}
