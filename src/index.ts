// Copperline router — Pi extension entry point.
//
//   pi -e ./src/index.ts --model copperline/auto
//
// Level 1: a virtual model `copperline/auto` whose route() runs before EVERY LLM call:
//          features → engine (advice) → policy (decision, floors last) → switch priced → record.
// Level 2: the `delegate_subtask` tool runs a child pi in a fresh context from a written spec.
// The plugin never rewrites provider requests and never edits Pi's context; it only picks
// the physical model and effort for each request (Pi assembles everything else).

import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { parse as parseYaml } from "yaml";
import { estimateCall, estimateSwitch, recordUsage, resetAllCaches } from "./cost.ts";
import { makeEngine } from "./engines/index.ts";
import { decide, floorsForPath, validatePolicy } from "./policy.ts";
import { patchGeminiPayload } from "./gemini.ts";
import { installThrottle } from "./throttle.ts";
import { type AssistantCall, buildReceipt, receiptText } from "./receipt.ts";
import { extractFeatures } from "./signals.ts";
import { renderSpec, runChild, type SubtaskSpec } from "./subtask.ts";
import type { CacheState, Engine, ModelInfo, Policy, Rung, Suggestion } from "./types.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const PLUGIN_VERSION = "1.0.0";

interface RouterState {
  rung: number;
  switches: number;
  switchAtCall: number; // assistant-call ordinal at the last switch
}

interface Pending {
  record: any;
  startedAt: number;
  modelKey: string;
}

export default function copperline(pi: ExtensionAPI) {
  if (process.env.COPPERLINE_CHILD === "1") return; // never route inside a sub-task child

  const policyPath = process.env.COPPERLINE_POLICY ?? join(ROOT, "policy", "copperline-policy.yaml");
  const policy: Policy = validatePolicy(parseYaml(readFileSync(policyPath, "utf8")));
  const engineName = process.env.COPPERLINE_ENGINE ?? policy.engine;
  const weightsPath = process.env.COPPERLINE_WEIGHTS ?? join(ROOT, "weights", "logistic-v0.json");
  const engine: Engine = makeEngine(engineName, policy.ladder.length - 1, weightsPath);

  // ── per-session runtime state (rebuilt on session_start) ──
  let traceDir = "";
  let taskId = "";
  let sessionId = "";
  let enabled = process.env.COPPERLINE_ROUTER !== "off";
  let seq = 0;
  const caches = new Map<string, CacheState>();
  const pending: Pending[] = [];
  const recent: any[] = []; // last decisions for /route
  const latencies: number[] = [];
  let subtaskCost = 0;
  let subtaskCount = 0;
  let compactedSinceLastCall = false;
  let lastState: RouterState | undefined;
  let parentSensitive: string[] = []; // floors the parent session has triggered; sub-tasks inherit them

  const modelInfo = (ctx: any, key: string): ModelInfo | undefined => {
    const [provider, ...rest] = key.split("/");
    const m = ctx.modelRegistry.find(provider, rest.join("/"));
    if (!m) return undefined;
    return {
      key,
      provider,
      prices: (policy as any).reference_prices?.[key] ?? m.cost,
      cacheTtlSec: m.promptCache?.short ?? 300,
      // Pi documents supportsMidConvoEffort only for the openai-responses / openai-codex-responses APIs. Pi's catalogue
      // also sets it on Anthropic models, but Anthropic says changing thinking settings invalidates cached messages,
      // so on any other API an effort change is priced as a cache miss.
      effortChangeKeepsCache: m.compat?.supportsMidConvoEffort === true && /^openai(-codex)?-responses$/.test(m.api),
      // Observed: openai-completions usage has no cache-write field; Pi books those tokens as input.
      writePremium: m.api !== "openai-completions",
    };
  };

  const trace = (rec: any) => {
    if (!traceDir) return;
    try {
      mkdirSync(traceDir, { recursive: true });
      appendFileSync(join(traceDir, `${safe(taskId)}.decisions.jsonl`), JSON.stringify(rec) + "\n");
    } catch (e) {
      process.stderr.write(`[copperline] trace write failed: ${e}\n`);
    }
  };

  // ── Level 1: the routed virtual model ──
  pi.registerVirtualModel<RouterState>({
    provider: "copperline",
    id: "auto",
    name: "Copperline router",
    thinkingLevels: ["medium"],
    contextWindow: 200_000,
    maxTokens: 64_000,
    async route(request: any, ctx: any) {
      const now = Date.now();
      const msgs = request.messages as any[];
      const assistantIdx = msgs.map((m, i) => (m.role === "assistant" ? i : -1)).filter((i) => i >= 0);
      const callOrdinal = assistantIdx.length;
      const st: RouterState | undefined = request.state ?? lastState;

      // Requests outside the agent loop (compaction summaries): current rung, no state, logged.
      if (request.reason === "direct") {
        const rung = policy.ladder[st?.rung ?? policy.default_rung];
        trace({ type: "direct_request", ts: iso(now), task_id: taskId, session_id: sessionId, model: rung.model, effort: rung.effort, note: "outside the agent loop (e.g. compaction summary); not a routing decision" });
        return routeTo(ctx, rung);
      }

      const since = st ? (assistantIdx[st.switchAtCall] ?? 0) : 0;
      const f = extractFeatures(policy, msgs, { sinceMessageIndex: since, reason: request.reason, callIndex: callOrdinal });
      parentSensitive = [...new Set([...parentSensitive, ...f.sensitiveTouched])];
      const current = st ? policy.ladder[st.rung] : null;
      const currentInfo = current ? modelInfo(ctx, current.model) : undefined;
      const currentWarm = !!current && !compactedSinceLastCall && !!currentInfo && estimateCall(currentInfo, caches.get(current.model), f.prefixTokens, 1, now).warm;

      // Engine advice (never trusted below a floor; see policy.decide)
      let advice: Suggestion | null = null;
      let engineError: string | undefined;
      try {
        if (engine.name === "jev") (engine as any).attach(ctx, () => firstUserText(msgs), request.signal);
        advice = await engine.suggest(f);
      } catch (e) {
        engineError = String(e);
      }

      const outTok = medianOutput(msgs);
      const growth = growthPerCall(msgs);
      const spent = spentSoFar(msgs) + subtaskCost;
      const switches = st?.switches ?? 0;
      // Hysteresis counts from the last real switch; the initial choice is not a switch.
      const callsSince = !st || st.switches === 0 ? 99 : callOrdinal >= st.switchAtCall ? callOrdinal - st.switchAtCall : 99;

      const estimateFor = (from: Rung, to: Rung) => {
        const a = modelInfo(ctx, from.model)!;
        const b = modelInfo(ctx, to.model)!;
        return estimateSwitch({
          current: a,
          currentState: compactedSinceLastCall ? undefined : caches.get(from.model),
          target: b,
          targetState: compactedSinceLastCall ? undefined : caches.get(to.model),
          promptTokens: f.prefixTokens,
          outputTokens: outTok,
          growthPerCall: growth,
          now,
          effortOnly: from.model === to.model,
        });
      };

      const d = decide(policy, f, advice, {
        current,
        spentUsd: spent,
        callsSinceSwitch: callsSince,
        switches,
        medianLatencyMs: median(latencies),
        currentCacheWarm: currentWarm,
        estimate: estimateFor,
      });

      // Price of staying is logged on every call, so any record can answer "what would staying have cost".
      const stayEstimate = current && currentInfo ? estimateCall(currentInfo, compactedSinceLastCall ? undefined : caches.get(current.model), f.prefixTokens, outTok, now) : null;
      const targetInfo = modelInfo(ctx, d.to.model);
      const goEstimate = targetInfo ? estimateCall(targetInfo, compactedSinceLastCall ? undefined : d.to.model === current?.model && d.kind === "effort" && !targetInfo.effortChangeKeepsCache ? undefined : caches.get(d.to.model), f.prefixTokens, outTok, now) : null;

      const loses = d.switched ? whatSwitchLoses(msgs, current!, d.to, currentInfo, f.prefixTokens, currentWarm) : [];
      const newState: RouterState | undefined =
        !st || d.switched ? { rung: d.to.rung, switches: switches + (d.switched ? 1 : 0), switchAtCall: d.switched || !st ? callOrdinal : st.switchAtCall } : undefined;
      if (newState) lastState = newState;

      const rec = {
        type: "decision",
        schema: 1,
        ts: iso(now),
        task_id: taskId,
        session_id: sessionId,
        seq: ++seq,
        level: "call",
        call_index: callOrdinal,
        reason: request.reason,
        plugin_version: PLUGIN_VERSION,
        policy_version: policy.version,
        engine: { name: engine.name, uses_llm: engine.usesLLM, inputs: f, output: advice, error: engineError },
        policy: { rule_fired: d.ruleFired, rules_evaluated: d.rulesEvaluated, floor_rung: d.floorRung, floor_reasons: d.floorReasons, from: current, to: d.to, kind: d.kind, switched: d.switched },
        cache: { current_model_warm: currentWarm, compacted_since_last_call: compactedSinceLastCall, spent_so_far_usd: round(spent) },
        estimate: {
          stay: stayEstimate,
          chosen: goEstimate,
          switch: d.estimate?.switch ?? null,
          extra_cost_of_switch_now_usd: d.estimate?.extraCostOfSwitchNowUsd ?? null,
          per_call_saving_after_usd: d.estimate?.perCallSavingAfterUsd ?? null,
          payback_calls: d.estimate ? d.estimate.paybackCalls : null,
          inputs: { prompt_tokens: f.prefixTokens, output_tokens: outTok, growth_per_call: growth },
        },
        loses,
        plain: d.plain,
        actual: null as any,
        task_outcome: null,
      };
      compactedSinceLastCall = false;
      pending.push({ record: rec, startedAt: now, modelKey: d.to.model });
      recent.push(rec);
      if (recent.length > 50) recent.shift();
      if (d.switched && ctx.hasUI) ctx.ui.setStatus("copperline", `route: ${d.to.name} (${d.ruleFired})`);
      return routeTo(ctx, d.to, newState);
    },
  });

  function routeTo(ctx: any, r: Rung, state?: RouterState) {
    const [provider, ...rest] = r.model.split("/");
    const model = ctx.modelRegistry.find(provider, rest.join("/"));
    if (!model) throw new Error(`[copperline] model ${r.model} from the policy is not in Pi's catalogue`);
    return { model, thinkingLevel: r.effort, state };
  }

  // After each response: attach the usage the provider actually reported, then write the record.
  installThrottle(pi, (rec) => trace({ ...rec, ts: iso(Date.now()), task_id: taskId }));

  // Gemini rejects history whose function calls came from another model; add Google's documented placeholder
  // signature to those calls (only when the request goes to a Google model). Nothing else is changed.
  pi.on("before_provider_request", (event: any) => {
    const { patched } = patchGeminiPayload(event?.payload);
    if (patched > 0) trace({ type: "gemini_signature_patch", ts: iso(Date.now()), task_id: taskId, patched_function_calls: patched });
    return undefined;
  });

  pi.on("message_end", async (event: any) => {
    const m = event.message;
    if (m?.role !== "assistant") return;
    const key = `${m.provider}/${m.model}`;
    const now = Date.now();
    const u = m.usage ?? {};
    recordUsage(caches, key, { input: u.input ?? 0, cacheRead: u.cacheRead ?? 0, cacheWrite: u.cacheWrite ?? 0 }, now);
    const p = pending.shift();
    if (!p) return; // routing off, or a call this plugin did not route
    const latency = now - p.startedAt;
    latencies.push(latency);
    if (latencies.length > 50) latencies.shift();
    const est = p.record.estimate.chosen;
    p.record.actual = {
      provider: m.provider,
      model: m.model,
      thinking_level: m.thinkingLevel ?? null,
      usage: { input: u.input ?? 0, output: u.output ?? 0, cacheRead: u.cacheRead ?? 0, cacheWrite: u.cacheWrite ?? 0, reasoning: u.reasoning ?? null },
      cost: u.cost ?? null,
      stop_reason: m.stopReason,
      error: m.errorMessage ?? null,
      latency_ms: latency,
      routed_model_matches: key === p.modelKey,
    };
    if (est) {
      const actualPrompt = (u.input ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0);
      p.record.estimate_check = {
        predicted_prompt_tokens: est.cachedTokens + est.uncachedTokens,
        actual_prompt_tokens: actualPrompt,
        predicted_cached_tokens: est.cachedTokens,
        actual_cached_tokens: u.cacheRead ?? 0,
        predicted_cost_usd: est.costUsd,
        actual_cost_usd: u.cost?.total ?? null,
      };
    }
    trace(p.record);
  });

  // Compaction rewrites the prompt head: treat it as the cache reset it is.
  // Observed in Pi 1.8.0 (e2e-evidence/compaction): Pi can compact AFTER route() has returned, because it
  // checks the routed model's window before sending. Then the reset hits the call already in flight (whose
  // estimate is stale and is marked so), and that call rebuilds the cache for the next one.
  pi.on("session_compact", async (event: any) => {
    resetAllCaches(caches);
    const inFlight = pending.at(-1);
    if (inFlight) inFlight.record.compaction_after_route = { reason: event.reason, tokens_before: event.compactionEntry?.tokensBefore ?? null, note: "estimate was made before this compaction; the call was sent with a rewritten prompt head" };
    else compactedSinceLastCall = true;
    trace({ type: "cache_reset", ts: iso(Date.now()), task_id: taskId, session_id: sessionId, cause: "compaction", compaction_reason: event.reason, tokens_before: event.compactionEntry?.tokensBefore ?? null, applies_to: inFlight ? `in-flight call seq ${inFlight.record.seq}` : "next call" });
  });

  // Pi may refresh a cache while idle; a successful warm keeps "time since last call" from going stale.
  pi.on("cache_warming_decision", async (event: any, ctx: any) => {
    const r = lastState ? policy.ladder[lastState.rung] : null;
    if (event.action === "warm" && r) {
      const s = caches.get(r.model);
      if (s) s.lastCallAt = Date.now();
    }
    trace({ type: "cache_warming", ts: iso(Date.now()), task_id: taskId, action: event.action, warm_cost: event.warmCost, miss_cost: event.missCost, model: r?.model ?? ctx.model?.id });
  });

  pi.on("session_start", async (event: any, ctx: any) => {
    sessionId = ctx.sessionManager.getSessionId?.() ?? "ephemeral";
    taskId = process.env.COPPERLINE_TASK_ID ?? sessionId;
    const sdir = ctx.sessionManager.getSessionDir?.();
    traceDir = process.env.COPPERLINE_TRACE_DIR ?? (sdir ? join(dirname(sdir), "copperline") : join(process.env.PI_CODING_AGENT_DIR ?? join(process.env.HOME ?? ".", ".pi", "agent"), "copperline"));
    // Rebuild cache map from the branch so a resumed session prices switches correctly.
    caches.clear();
    for (const e of ctx.sessionManager.getBranch?.() ?? []) {
      if (e.type === "compaction") resetAllCaches(caches);
      const m = e.type === "message" ? e.message : null;
      if (m?.role === "assistant" && m.usage) recordUsage(caches, `${m.provider}/${m.model}`, m.usage, m.timestamp ?? 0);
    }
    trace({
      type: "plugin_loaded",
      ts: iso(Date.now()),
      task_id: taskId,
      session_id: sessionId,
      reason: event.reason,
      plugin_version: PLUGIN_VERSION,
      pi_version: piVersion(),
      policy_file: policyPath,
      policy_version: policy.version,
      engine: engine.name,
      routing_enabled: enabled,
      selected_model: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : null,
      cwd: ctx.cwd,
      harbor: !!process.env.COPPERLINE_HARBOR,
    });
    if (!enabled && ctx.model?.provider === "copperline") await pinOff(ctx, "COPPERLINE_ROUTER=off");
  });

  // ── Receipt at the end of each task ──
  pi.on("agent_settled", async (_event: any, ctx: any) => {
    const calls: AssistantCall[] = [];
    let afterCompaction = false;
    for (const e of ctx.sessionManager.getBranch?.() ?? []) {
      if (e.type === "compaction") afterCompaction = true;
      const m = e.type === "message" ? e.message : null;
      if (m?.role === "assistant" && m.usage) {
        calls.push({ provider: m.provider, model: m.model, timestamp: m.timestamp ?? 0, usage: m.usage, afterCompaction });
        afterCompaction = false;
      }
    }
    if (!calls.length) return;
    const r = buildReceipt({
      calls,
      priceOf: (k) => modelInfo(ctx, k),
      pinned: modelInfo(ctx, policy.pinned_model),
      taskId,
      sessionId,
      routing: enabled ? "on" : "off",
      policyVersion: policy.version,
      engine: engine.name,
      switches: lastState?.switches ?? 0,
      subtaskCost,
      subtaskCount,
    });
    const text = receiptText(r);
    if (traceDir) {
      mkdirSync(traceDir, { recursive: true });
      writeFileSync(join(traceDir, `${safe(taskId)}.receipt.json`), JSON.stringify(r, null, 2));
      writeFileSync(join(traceDir, `${safe(taskId)}.receipt.txt`), text + "\n");
    }
    trace({ type: "receipt", ts: iso(Date.now()), ...r });
    if (ctx.hasUI) ctx.ui.notify(text, "info");
    else process.stderr.write(text + "\n");
  });

  // ── The engineer can see and stop it ──
  pi.registerCommand("route", {
    description: "Explain recent routing decisions · /route off · /route on · /route receipt",
    handler: async (args: string, ctx: any) => {
      const a = (args ?? "").trim();
      if (a === "off") return pinOff(ctx, "/route off");
      if (a === "on") {
        const v = ctx.modelRegistry.find("copperline", "auto");
        if (!v) return ctx.ui.notify("copperline/auto is not registered", "error");
        enabled = true;
        await pi.setModel(v);
        trace({ type: "routing_toggled", ts: iso(Date.now()), task_id: taskId, enabled: true });
        return ctx.ui.notify("Routing is ON (copperline/auto). The next call may switch model, which costs a cache rebuild.", "info");
      }
      if (a === "receipt") {
        const p = traceDir && join(traceDir, `${safe(taskId)}.receipt.txt`);
        return ctx.ui.notify(p && existsSync(p) ? readFileSync(p, "utf8") : "No receipt yet: one is written when the task finishes.", "info");
      }
      ctx.ui.notify(explain(a ? parseInt(a, 10) || 5 : 5), "info");
    },
  });

  async function pinOff(ctx: any, why: string) {
    const [provider, ...rest] = policy.pinned_model.split("/");
    const m = ctx.modelRegistry.find(provider, rest.join("/"));
    if (!m) return ctx.ui?.notify?.(`Pinned model ${policy.pinned_model} not found`, "error");
    enabled = false;
    const ok = await pi.setModel(m);
    pi.setThinkingLevel(policy.pinned_effort);
    trace({ type: "routing_toggled", ts: iso(Date.now()), task_id: taskId, enabled: false, why, pinned: policy.pinned_model, ok });
    ctx.ui?.notify?.(`Routing is OFF. Pi is pinned to ${policy.pinned_model} (effort ${policy.pinned_effort}) for every call. /route on to resume.`, "info");
  }

  function explain(n: number): string {
    const recs = recent.slice(-n);
    if (!recs.length) return "No routing decisions yet in this session." + (enabled ? "" : " Routing is OFF.");
    const lines = [`Routing is ${enabled ? "ON" : "OFF"} · policy v${policy.version} · engine ${engine.name}. Last ${recs.length} decisions:`];
    for (const r of recs) {
      const e = r.estimate;
      const act = r.actual ? ` Actual: ${r.actual.usage.cacheRead} cached + ${r.actual.usage.input + r.actual.usage.cacheWrite} uncached tokens, $${(r.actual.cost?.total ?? 0).toFixed(4)}.` : "";
      const stay = e.stay ? ` (staying would have cost ~$${e.stay.costUsd.toFixed(4)})` : "";
      lines.push(`#${r.seq} call ${r.call_index}: ${r.plain}${r.policy.switched ? stay : ""}${act}`);
      if (r.loses?.length) lines.push(`    lost at this switch: ${r.loses.join("; ")}`);
    }
    lines.push("Turn routing off: /route off");
    return lines.join("\n");
  }

  // ── Level 2: sub-tasks in a fresh context ──
  if (policy.subtasks.enabled) {
    pi.registerTool({
      name: "delegate_subtask",
      label: "Delegate sub-task",
      description:
        "Hand a self-contained piece of work (e.g. write a regression test, investigate one module) to a fresh agent that does NOT see this conversation. Give it everything it needs in the spec. Returns its final report.",
      promptSnippet: "Delegate a self-contained sub-task to a fresh-context agent with a written spec",
      promptGuidelines: ["Use delegate_subtask only for self-contained work whose spec fits in a few paragraphs; put every fact the sub-agent needs in known_facts."],
      parameters: Type.Object({
        title: Type.String(),
        goal: Type.String(),
        known_facts: Type.Array(Type.String()),
        files: Type.Array(Type.String()),
        constraints: Type.Array(Type.String()),
        acceptance: Type.String({ description: "How the sub-agent checks it is done, e.g. a test command" }),
      }),
      async execute(_id: string, params: SubtaskSpec, signal: AbortSignal | undefined, _onUpdate: any, ctx: any) {
        if (subtaskCount >= policy.subtasks.max_per_task) {
          return { content: [{ type: "text", text: `Sub-task limit (${policy.subtasks.max_per_task}) reached; do it in this session.` }], details: {}, isError: true };
        }
        subtaskCount++;
        const spec = renderSpec(params);
        const msgs = [{ role: "user", content: spec }];
        const f = extractFeatures(policy, msgs as any, { reason: "subtask", callIndex: 0 });
        for (const p of params.files) for (const id of floorsForPath(policy, p)) if (!f.sensitiveTouched.includes(id)) f.sensitiveTouched.push(id);
        // A sub-task can never escape a floor its parent is under.
        for (const id of parentSensitive) if (!f.sensitiveTouched.includes(id)) f.sensitiveTouched.push(id);
        let advice: Suggestion | null = null;
        try {
          advice = engine.name === "jev" ? null : await engine.suggest(f);
        } catch {}
        const adv = advice ?? { rung: policy.subtasks.start_rung_if_no_advice, confidence: 0, rationale: "no advice; subtask default" };
        const d = decide(policy, f, adv, { current: null, spentUsd: 0, callsSinceSwitch: 0, switches: 0, medianLatencyMs: null, currentCacheWarm: false, estimate: () => null as any });
        const info = modelInfo(ctx, d.to.model);
        const est = info ? estimateCall(info, undefined, f.prefixTokens + 3000, 800, Date.now()) : null; // +~3k for Pi's own system prompt and tools
        const t0 = Date.now();
        const res = await runChild({ piBin: process.execPath, piArgsPrefix: [process.argv[1]], cwd: ctx.cwd, model: d.to.model, effort: d.to.effort, prompt: spec, timeoutSec: policy.subtasks.timeout_seconds, signal });
        subtaskCost += res.usage.costTotal;
        if (res.usage.calls) {
          pi.appendUsage({ kind: "subagent", provider: res.usage.provider!, model: res.usage.model!, usage: { input: res.usage.input, output: res.usage.output, cacheRead: res.usage.cacheRead, cacheWrite: res.usage.cacheWrite, totalTokens: res.usage.input + res.usage.output + res.usage.cacheRead + res.usage.cacheWrite, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: res.usage.costTotal } } as any, note: params.title });
        }
        trace({
          type: "decision",
          schema: 1,
          ts: iso(t0),
          task_id: taskId,
          session_id: sessionId,
          seq: ++seq,
          level: "subtask",
          reason: "subtask",
          plugin_version: PLUGIN_VERSION,
          policy_version: policy.version,
          engine: { name: engine.name, uses_llm: engine.usesLLM, inputs: f, output: advice },
          policy: { rule_fired: d.ruleFired, rules_evaluated: d.rulesEvaluated, floor_rung: d.floorRung, floor_reasons: d.floorReasons, from: null, to: d.to, kind: "initial", switched: false },
          context_received: { kind: "written spec only (no parent history)", spec_chars: spec.length, spec_tokens_est: Math.round(spec.length / 4), spec },
          estimate: { stay: null, chosen: est, note: "fresh context: cache is cold by construction, so choosing any model costs the same cache write" },
          loses: ["parent conversation history (by design)", "parent's prompt cache (child builds its own)"],
          plain: `Sub-task "${params.title}" ran on ${d.to.name} (${d.to.model}, effort ${d.to.effort}) in a fresh context because ${d.ruleFired}.`,
          actual: { usage: res.usage, latency_ms: Date.now() - t0, exit_code: res.exitCode, error: res.exitCode === 0 ? null : res.stderr.slice(-500) },
          task_outcome: null,
        });
        const header = `[sub-task ran on ${d.to.model} · ${res.usage.calls} calls · $${res.usage.costTotal.toFixed(4)}]`;
        return {
          content: [{ type: "text", text: `${header}\n${res.text || "(no report)"}${res.exitCode === 0 ? "" : `\n(exit ${res.exitCode}) ${res.stderr.slice(-800)}`}` }],
          details: { model: d.to.model, usage: res.usage },
          isError: res.exitCode !== 0,
        };
      },
    });
  }

  // ── helpers ──
  function whatSwitchLoses(msgs: any[], from: Rung, to: Rung, fromInfo: ModelInfo | undefined, prompt: number, warm: boolean): string[] {
    const out: string[] = [];
    if (from.model !== to.model) {
      out.push(warm ? `warm prompt cache of ~${prompt} tokens on ${from.model} (the new model must write its own)` : `nothing cached (the ${from.model} cache was already cold)`);
      const thinking = msgs.filter((m) => m.role === "assistant" && `${m.provider}/${m.model}` !== to.model && Array.isArray(m.content) && m.content.some((b: any) => b.type === "thinking")).length;
      if (thinking) out.push(`thinking blocks of ${thinking} earlier responses (Pi does not replay another model's thinking to ${to.model})`);
      if (from.model.split("/")[0] !== to.model.split("/")[0]) out.push(`provider-specific tool-call ids and reasoning signatures (${from.model.split("/")[0]} → ${to.model.split("/")[0]}); Pi re-serialises the history`);
    } else {
      out.push(fromInfo?.effortChangeKeepsCache ? "nothing: effort change on a model that keeps the cache" : `effort change ${from.effort}→${to.effort}: treated as a cache miss for ${from.model} (provider not known to keep the cache across effort changes)`);
    }
    return out;
  }
}

function firstUserText(msgs: any[]): string {
  const m = msgs.find((x) => x.role === "user");
  if (!m) return "";
  return typeof m.content === "string" ? m.content : (m.content ?? []).map((b: any) => b.text ?? "").join("\n");
}
function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}
function medianOutput(msgs: any[]): number {
  const outs = msgs.filter((m) => m.role === "assistant" && m.usage).map((m) => m.usage.output ?? 0).slice(-8);
  return median(outs) ?? 800;
}
function growthPerCall(msgs: any[]): number {
  const ps = msgs.filter((m) => m.role === "assistant" && m.usage).map((m) => (m.usage.input ?? 0) + (m.usage.cacheRead ?? 0) + (m.usage.cacheWrite ?? 0));
  if (ps.length < 2) return 2000;
  const d: number[] = [];
  for (let i = Math.max(1, ps.length - 6); i < ps.length; i++) if (ps[i] > ps[i - 1]) d.push(ps[i] - ps[i - 1]);
  return median(d) ?? 2000;
}
function spentSoFar(msgs: any[]): number {
  return msgs.filter((m) => m.role === "assistant").reduce((s, m) => s + (m.usage?.cost?.total ?? 0), 0);
}
function piVersion(): string | null {
  try {
    let d = dirname(realpathSync(process.argv[1] ?? "."));
    for (let i = 0; i < 6; i++) {
      const p = join(d, "package.json");
      if (existsSync(p)) {
        const j = JSON.parse(readFileSync(p, "utf8"));
        if (j.name?.includes("pi-coding-agent")) return j.version;
      }
      d = dirname(d);
    }
  } catch {}
  return null;
}
const iso = (t: number) => new Date(t).toISOString();
const round = (x: number) => Math.round(x * 1e6) / 1e6;
const safe = (s: string) => s.replace(/[^\w.-]+/g, "_");
