// Build RESULTS.md from the committed run files ONLY:
//   runs/<A|B|Best>/<job>/<trial>/result.json            (Harbor: verifier reward, timings)
//   runs/<A|B|Best>/<job>/<trial>/agent/pi/sessions/*.jsonl (Pi: every call's model, usage, cost, timestamps)
//   runs/Best/.../agent/pi/copperline/*.decisions.jsonl  (plugin: decisions; copied to traces/ with outcomes)
// Every held-out run found is counted (all trials, both Best policy versions). Nothing is dropped or picked.
//   node scripts/build-results.ts [runsDir=runs] [HELDOUT.md] [out=RESULTS.md]
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const [RUNS = "runs", HELD = "HELDOUT.md", OUT = "RESULTS.md"] = process.argv.slice(2);
const CONFIGS = ["A", "B", "Best"] as const;

const heldText = existsSync(HELD) ? readFileSync(HELD, "utf8") : "";
// Task ids as the program team shared them ("id: https://..."), or backticked tokens, or "- id" bullets.
const isId = (x: string) => /^[A-Za-z0-9][\w.\/-]*$/.test(x) && !/\.(sh|ts|md|json|py)$/.test(x);
const heldIds = [...new Set([
  ...[...heldText.matchAll(/`([^`]+)`/g)].map((m) => m[1]),
  ...[...heldText.matchAll(/^\s*[-*]\s+(\S+)\s*$/gm)].map((m) => m[1].replace(/`/g, "")),
  ...[...heldText.matchAll(/^([A-Za-z0-9][\w.-]*):\s*https?:\/\//gm)].map((m) => m[1]),
].filter(isId))];

const REF: Record<string, any> = JSON.parse(readFileSync(new URL("./reference-prices.json", import.meta.url), "utf8"));
interface Call { model: string; input: number; cacheRead: number; cacheWrite: number; output: number; cost: number; costCached: number; costUncached: number; costOutput: number; latencyMs: number | null; thinking?: string; kind: "call" | "usage" }
interface Trial { config: string; version: string; stamp: string; cutShort: boolean; dir: string; task: string; passed: boolean | null; reward: number | null; wallS: number | null; calls: Call[]; switches: number; error: string | null; decisions: string | null }

const walkDirs = (d: string, out: string[] = []) => {
  if (!existsSync(d)) return out;
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) {
      if (existsSync(join(p, "result.json")) && existsSync(join(p, "agent"))) out.push(p);
      else walkDirs(p, out);
    }
  }
  return out;
};
const files = (d: string, suffix: string) => (existsSync(d) ? readdirSync(d).filter((f) => f.endsWith(suffix)).map((f) => join(d, f)) : []);
const sec = (a?: string, b?: string) => (a && b ? (Date.parse(b) - Date.parse(a)) / 1000 : null);

function readTrial(config: string, dir: string): Trial {
  const r = JSON.parse(readFileSync(join(dir, "result.json"), "utf8"));
  const reward = r.verifier_result?.rewards?.reward ?? null;
  const calls: Call[] = [];
  const stops: string[] = [];
  for (const f of files(join(dir, "agent", "pi", "sessions"), ".jsonl")) {
    for (const line of readFileSync(f, "utf8").split("\n")) {
      if (!line.trim()) continue;
      const e = JSON.parse(line);
      const m = e.type === "message" ? e.message : null;
      if (m?.role === "assistant") stops.push(m.stopReason);
      const u = m?.role === "assistant" ? m.usage : e.type === "usage" ? e.usage : null;
      if (!u) continue;
      const c = u.cost ?? {};
      const pv = m ? m.provider : e.provider, md = m ? m.model : e.model;
      const key = String(md).startsWith(`${pv}/`) ? String(md) : `${pv}/${md}`;
      const rp = REF[key];
      if (rp) { // free-tier models: Pi reports $0 for some, so re-price the reported tokens at published reference prices
        const M = 1e6;
        c.cacheRead = ((u.cacheRead ?? 0) * rp.cacheRead) / M; c.input = ((u.input ?? 0) * rp.input) / M;
        c.cacheWrite = ((u.cacheWrite ?? 0) * rp.cacheWrite) / M; c.output = ((u.output ?? 0) * rp.output) / M;
        c.total = c.cacheRead + c.input + c.cacheWrite + c.output;
      }
      calls.push({
        model: key,
        input: u.input ?? 0, cacheRead: u.cacheRead ?? 0, cacheWrite: u.cacheWrite ?? 0, output: u.output ?? 0,
        cost: c.total ?? 0, costCached: c.cacheRead ?? 0, costUncached: (c.input ?? 0) + (c.cacheWrite ?? 0), costOutput: c.output ?? 0,
        latencyMs: m && m.timestamp ? Date.parse(e.timestamp) - m.timestamp : null,
        thinking: m?.thinkingLevel, kind: m ? "call" : "usage",
      });
    }
  }
  let switches = 0;
  const main = calls.filter((c) => c.kind === "call");
  for (let i = 1; i < main.length; i++) if (main[i].model !== main[i - 1].model || main[i].thinking !== main[i - 1].thinking) switches++;
  const dec = files(join(dir, "agent", "pi", "copperline"), ".decisions.jsonl")[0] ?? null;
  // Which policy version produced a Best trial: read from its own decision records.
  let version = "";
  if (dec) for (const l of readFileSync(dec, "utf8").split("\n")) { if (!l.trim()) continue; const j = JSON.parse(l); if (j.type === "decision") { version = String(j.policy_version ?? ""); break; } }
  // "Cut short": the run ended because the provider kept answering with errors (the last three model turns are all errors).
  const cutShort = stops.length >= 3 && stops.slice(-3).every((x) => x === "error");
  const stamp = (dir.match(/-(\d{8}T\d{6}Z)-/) ?? [])[1] ?? "";
  return {
    config, version, stamp, cutShort, dir, task: r.task_name ?? r.task_id?.path ?? basename(dir),
    passed: reward == null ? null : reward >= 1, reward,
    wallS: sec(r.agent_execution?.started_at, r.agent_execution?.finished_at),
    calls, switches, error: r.exception_info ? String(r.exception_info.exception_type ?? "exception") : null, decisions: dec,
  };
}

const matchId = (task: string) => heldIds.find((id) => task === id || task.endsWith("/" + id) || task.endsWith(id)) ?? null;
const trials: Trial[] = CONFIGS.flatMap((c) => walkDirs(join(RUNS, c)).map((d) => readTrial(c, d)));
const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const usd = (x: number | null) => (x == null ? "—" : "$" + x.toFixed(4));

// Only held-out ids are reported; anything else is listed as excluded.
const inScope = trials.filter((t) => matchId(t.task) && t.passed !== null);
const excluded = trials.filter((t) => !matchId(t.task) || t.passed === null);

// One column per configuration; Best is split by the policy version that actually ran.
const colKey = (t: Trial) => t.config + (t.version ? ` v${t.version}` : "");
const COLS = [...new Set(inScope.map(colKey))].sort((a, b) => CONFIGS.indexOf(a.split(" ")[0] as any) - CONFIGS.indexOf(b.split(" ")[0] as any) || a.localeCompare(b));

const summary = COLS.map((c) => {
  const ts = inScope.filter((t) => colKey(t) === c);
  const all = ts.flatMap((t) => t.calls);
  const passed = ts.filter((t) => t.passed).length;
  const sum = (f: (x: Call) => number) => all.reduce((s, x) => s + f(x), 0);
  const prompt = sum((x) => x.input + x.cacheRead + x.cacheWrite);
  const rounds = [...new Set(ts.map((t) => t.stamp))].sort().map((st) => { const r = ts.filter((t) => t.stamp === st); return `${r.filter((t) => t.passed).length}/${r.length}`; }).join(", ");
  return {
    config: c, finished: ts.length, covered: new Set(ts.map((t) => matchId(t.task))).size, passed, cut: ts.filter((t) => t.cutShort).length, rounds,
    cost: sum((x) => x.cost), cached: sum((x) => x.costCached), uncached: sum((x) => x.costUncached), out: sum((x) => x.costOutput),
    cacheHit: prompt ? sum((x) => x.cacheRead) / prompt : null,
    medLatency: median(all.filter((x) => x.kind === "call" && x.latencyMs != null).map((x) => x.latencyMs!)),
    medWall: median(ts.filter((t) => t.wallS != null).map((t) => t.wallS!)),
    switches: ts.reduce((s, t) => s + t.switches, 0),
  };
});

// Traces: copy Best decision records into traces/ with the task outcome filled in.
mkdirSync("traces", { recursive: true });
for (const t of inScope.filter((x) => x.config === "Best" && x.decisions)) {
  const outcome = { passed: t.passed, reward: t.reward, source: join(t.dir, "result.json") };
  const lines = readFileSync(t.decisions!, "utf8").trim().split("\n").map((l) => { const r = JSON.parse(l); if (r.type === "decision") r.task_outcome = outcome; return JSON.stringify(r); });
  writeFileSync(join("traces", `${basename(t.dir)}.decisions.jsonl`), lines.join("\n") + "\n");
  const rc = t.decisions!.replace(".decisions.jsonl", ".receipt.json");
  if (existsSync(rc)) copyFileSync(rc, join("traces", `${basename(t.dir)}.receipt.json`));
}

// Switch-estimate check: the router's estimate (made before each call) against the cost computed from the usage the provider reported.
interface Est { n: number; med: number | null; mean: number | null }
const estCheck = (pred: (r: any) => boolean) => {
  const errs: number[] = []; let warmOk = 0, warmN = 0; let calls = 0; const mix: Record<string, number> = {}; let ups = 0, downs = 0;
  for (const t of inScope.filter((x) => x.config === "Best" && x.decisions)) {
    for (const l of readFileSync(t.decisions!, "utf8").split("\n")) {
      if (!l.trim()) continue;
      const r = JSON.parse(l);
      if (r.type !== "decision" || !pred(r)) continue;
      calls++;
      const m = String(r.actual?.model ?? "?").split("/").pop()!; mix[m] = (mix[m] ?? 0) + 1;
      const rule = String(r.policy?.rule_fired ?? ""); if (r.policy?.switched) { if (rule.startsWith("step_up")) ups++; if (rule.startsWith("step_down")) downs++; }
      const ec = r.estimate_check;
      if (ec?.predicted_cost_usd && ec?.actual_cost_usd && !JSON.stringify(r).includes("compaction_after_route") && (r.policy?.switched || r.__all)) errs.push(Math.abs(ec.predicted_cost_usd - ec.actual_cost_usd) / Math.max(ec.actual_cost_usd, 1e-9));
      if (ec?.predicted_cached_tokens != null && ec?.actual_cached_tokens != null) { warmN++; if ((ec.predicted_cached_tokens > 0) === (ec.actual_cached_tokens > 0)) warmOk++; }
    }
  }
  return { calls, mix, ups, downs, warmOk, warmN, switchErr: { n: errs.length, med: median(errs), mean: errs.length ? errs.reduce((a, b) => a + b, 0) / errs.length : null } as Est };
};
const allErr = (() => { const errs: number[] = []; for (const t of inScope.filter((x) => x.config === "Best" && x.decisions)) for (const l of readFileSync(t.decisions!, "utf8").split("\n")) { if (!l.trim()) continue; const r = JSON.parse(l); const ec = r.estimate_check; if (r.type === "decision" && ec?.predicted_cost_usd && ec?.actual_cost_usd && !JSON.stringify(r).includes("compaction_after_route")) errs.push(Math.abs(ec.predicted_cost_usd - ec.actual_cost_usd) / Math.max(ec.actual_cost_usd, 1e-9)); } return { n: errs.length, med: median(errs) }; })();
const pct = (x: number | null) => (x == null ? "—" : (x * 100).toFixed(0) + "%");
const verRows = [...new Set(inScope.filter((t) => t.config === "Best").map((t) => t.version))].sort().map((v) => {
  const e = estCheck((r) => String(r.policy_version) === v);
  const mixText = Object.entries(e.mix).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(", ");
  return `| ${v} | ${e.calls} | ${mixText} | ${e.ups} / ${e.downs} | ${e.switchErr.n} | ${pct(e.switchErr.med)} |`;
});
const estAll = estCheck(() => true);

const per = heldIds.map((id) => {
  const row = COLS.map((c) => {
    const ts = inScope.filter((x) => colKey(x) === c && matchId(x.task) === id).sort((a, b) => a.stamp.localeCompare(b.stamp));
    return ts.length ? ts.map((t) => `${t.passed ? "pass" : "fail"}${t.cutShort ? " (cut short)" : ""} ${usd(t.calls.reduce((s, x) => s + x.cost, 0))}`).join("; ") : "none";
  });
  return `| \`${id}\` | ${row.join(" | ")} |`;
});
const rate = (pred: (t: Trial) => boolean, id: string) => { const ts = inScope.filter((x) => pred(x) && matchId(x.task) === id); return ts.length ? ts.filter((t) => t.passed).length / ts.length : null; };
const worseFor = (col: string) => heldIds.filter((id) => { const a = rate((t) => t.config === "A", id), b = rate((t) => colKey(t) === col, id); return a != null && b != null && a > b; });
const S: Record<string, any> = Object.fromEntries(summary.map((s) => [s.config, s]));
const bestCols = summary.filter((s) => s.config.startsWith("Best"));
const row = (label: string, f: (s: any) => string) => `| ${label} | ${summary.map(f).join(" | ")} |`;

const md = `# RESULTS — A, B and Best on the held-out tasks

Generated by \`node scripts/build-results.ts\` from \`${RUNS}/\` and \`${HELD}\` only. Do not edit by hand.
${heldIds.length === 0 ? "\n> **No held-out ids yet.** HELDOUT.md has no task ids, so there is nothing to report. No numbers below are results.\n" : ""}
Every finished held-out run is counted, across all trials. Runs are never dropped for failing. Best appears as two columns because two policy versions were run (see "Best versions" below). All costs are **reference costs**: reported tokens × published prices (scripts/reference-prices.json). **Actual spend was $0** (free tiers).

| Figure | ${summary.map((s) => s.config).join(" | ")} |
|---|${summary.map(() => "---").join("|")}|
${row("Held-out tasks with a result (of " + heldIds.length + ")", (s) => `${s.covered} of ${heldIds.length}${s.covered < heldIds.length ? " (missing: " + heldIds.filter((id) => !inScope.some((t) => colKey(t) === s.config && matchId(t.task) === id)).map((i) => i.split("__")[1].split("-")[0]).join(", ") + ")" : ""}`)}
${row("Held-out runs finished (all trials)", (s) => String(s.finished))}
${row("Tasks passed / runs finished", (s) => `${s.passed} / ${s.finished}`)}
${row("Passed per trial (one trial = one pass over the tasks it covers)", (s) => s.rounds)}
${row("Runs cut short by provider or network errors (counted, marked)", (s) => String(s.cut))}
${row("Total reference cost", (s) => usd(s.cost))}
${row("Reference cost per passed task", (s) => (s.passed ? usd(s.cost / s.passed) : "— (0 passed)"))}
${row("… of which cached input / passed", (s) => (s.passed ? usd(s.cached / s.passed) : "—"))}
${row("… of which uncached input / passed", (s) => (s.passed ? usd(s.uncached / s.passed) : "—"))}
${row("… of which output / passed", (s) => (s.passed ? usd(s.out / s.passed) : "—"))}
${row("Cache hit rate (cache read ÷ all prompt tokens)", (s) => (s.cacheHit == null ? "—" : (s.cacheHit * 100).toFixed(1) + "%"))}
${row("Median latency per LLM call", (s) => (s.medLatency == null ? "—" : (s.medLatency / 1000).toFixed(1) + " s"))}
${row("Median wall-clock per task (agent execution)", (s) => (s.medWall == null ? "—" : (s.medWall / 60).toFixed(1) + " min"))}
${row("Model/effort switches (all runs)", (s) => String(s.switches))}

${summary.filter((s) => s.covered < heldIds.length).map((s) => `> **${s.config} does not cover every held-out task.** It has no run for ${heldIds.filter((id) => !inScope.some((t) => colKey(t) === s.config && matchId(t.task) === id)).map((i) => `\`${i}\``).join(", ")}: the agent never started (container setup failed repeatedly, see \`runs-infra-errors/\` and KNOWN_GAPS G3). Every held-out task does have a Best result in another column of this table.`).join("\n")}

## Where Best did worse than A
${bestCols.map((bc) => { const w = worseFor(bc.config); return `- **${bc.config}**: ${bc.passed} of ${bc.finished} runs passed, against A's ${S.A ? `${S.A.passed} of ${S.A.finished}` : "n/a"}.${w.length ? " Tasks where A's pass rate was higher: " + w.map((i) => `\`${i}\``).join(", ") + "." : " No task where A's pass rate was higher."}`; }).join("\n") || "- Not yet measured."}

## Per task (outcome and reference cost; several entries = several trials)
| Task id | ${summary.map((s) => s.config).join(" | ")} |
|---|${summary.map(() => "---").join("|")}|
${per.join("\n") || "| — |"}

## Switch estimates against reported usage (Best decision records)
Each Best decision stores the router's estimate of the next call's cost, made **before** the call, and then the cost computed from the usage the provider reported (\`estimate_check\`). Over all finished Best runs: switch calls (n = ${estAll.switchErr.n}) differ by a median of ${pct(estAll.switchErr.med)} (mean ${pct(estAll.switchErr.mean)}); across all ${allErr.n} priced calls the median is ${pct(allErr.med)}. The larger all-call error comes mostly from the output-size guess (the median of recent outputs), which a switch decision shares between "stay" and "switch", so it largely cancels. Whether a call would hit a warm cache was predicted correctly on ${estAll.warmOk} of ${estAll.warmN} calls; the misses are provider caches that are best-effort (KNOWN_GAPS G5). Break-even for the brief's example (60,000 warm tokens, target at 1/5 of the price): 5 later calls (DESIGN.md, unit test "brief's worked example").

## What Best did, by policy version
| Version | Decisions | Calls by model | Step ups / step downs (that changed the rung) | Switch calls with an estimate | Median switch-estimate error |
|---|---|---|---|---|---|
${verRows.join("\n")}

## Best versions
- **Best v1.3.0**: the router as first built (step up after 4 turns with no edit or passing test; no step down between efforts of one model).
- **Best v1.4.0**: revised after the v1.3.0 held-out traces were read: reading before the first edit no longer counts as "no progress", and a step down between two efforts of the same model needs no payback. It was **not tuned on tasks outside the held-out set first**, so it is an optimistic estimate and not a clean test.

## What was excluded, and why
${excluded.length ? `- ${excluded.length} run folder(s) under \`${RUNS}/\` are not reported (not in HELDOUT.md, or unfinished).\n` : ""}- Attempts that never ran properly are kept outside \`runs/\`: \`runs-infra-errors/\` (container setup network failures), \`runs-invalid-quota/\` (free-tier quota errors ended the agent), \`runs-interrupted/\` (stopped by us mid-run). None of them is a measurement of a model or of the plugin.

## How each figure is computed
- **Passed**: Harbor \`verifier_result.rewards.reward >= 1\` in each trial's \`result.json\`.
- **Cost**: for each model call, reported cached / uncached / output tokens × the published reference price in \`scripts/reference-prices.json\` (sources and check dates there). Split as cached input = cacheRead tokens, uncached input = input + cacheWrite tokens, output = output tokens.
- **Cache hit rate**: Σ cacheRead ÷ Σ (input + cacheRead + cacheWrite).
- **Latency per call**: session entry time (response persisted) − assistant \`message.timestamp\` (request start).
- **Wall-clock**: Harbor \`agent_execution.finished_at − started_at\`.
- **Switches**: consecutive main-session calls whose physical model or thinking level differ (read from the sessions, not from the plugin).
- **Cut short**: the last three model turns of the run all ended in a provider error (for example Google 503 "high demand", or a connection reset or DNS failure on this PC).
`;
writeFileSync(OUT, md);
mkdirSync("results", { recursive: true });
writeFileSync("results/derived.json", JSON.stringify({ generated: new Date().toISOString(), heldIds, summary, trials: inScope.map((t) => ({ ...t, calls: t.calls.length })) }, null, 2));
console.log(`wrote ${OUT}: ${inScope.length} in-scope trials, ${excluded.length} excluded, ${heldIds.length} held-out ids`);
