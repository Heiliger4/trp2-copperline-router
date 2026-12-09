// Build RESULTS.md from the committed run files ONLY:
//   runs/<A|B|Best>/<job>/<trial>/result.json            (Harbor: verifier reward, timings)
//   runs/<A|B|Best>/<job>/<trial>/agent/pi/sessions/*.jsonl (Pi: every call's model, usage, cost, timestamps)
//   runs/Best/.../agent/pi/copperline/*.decisions.jsonl  (plugin: decisions; copied to traces/ with outcomes)
// Every figure is printed with the files it came from (results/derived.json).
//   node scripts/build-results.ts [runsDir=runs] [HELDOUT.md] [out=RESULTS.md]
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const [RUNS = "runs", HELD = "HELDOUT.md", OUT = "RESULTS.md"] = process.argv.slice(2);
const CONFIGS = ["A", "B", "Best"] as const;

const heldText = existsSync(HELD) ? readFileSync(HELD, "utf8") : "";
// Task ids: backticked tokens or "- id" bullets; never file names or text with spaces.
const isId = (x: string) => /^[A-Za-z0-9][\w.\/-]*$/.test(x) && !/\.(sh|ts|md|json|py)$/.test(x);
const heldIds = [...new Set([...[...heldText.matchAll(/`([^`]+)`/g)].map((m) => m[1]), ...[...heldText.matchAll(/^\s*[-*]\s+(\S+)\s*$/gm)].map((m) => m[1].replace(/`/g, ""))].filter(isId))];

interface Call { model: string; input: number; cacheRead: number; cacheWrite: number; output: number; cost: number; costCached: number; costUncached: number; costOutput: number; latencyMs: number | null; thinking?: string; kind: "call" | "usage" }
interface Trial { config: string; dir: string; task: string; passed: boolean | null; reward: number | null; wallS: number | null; calls: Call[]; switches: number; error: string | null; decisions: string | null }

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
  for (const f of files(join(dir, "agent", "pi", "sessions"), ".jsonl")) {
    for (const line of readFileSync(f, "utf8").split("\n")) {
      if (!line.trim()) continue;
      const e = JSON.parse(line);
      const m = e.type === "message" ? e.message : null;
      const u = m?.role === "assistant" ? m.usage : e.type === "usage" ? e.usage : null;
      if (!u) continue;
      const c = u.cost ?? {};
      calls.push({
        model: m ? `${m.provider}/${m.model}` : `${e.provider}/${e.model}`,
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
  return {
    config, dir, task: r.task_name ?? r.task_id?.path ?? basename(dir),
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
const inScope = trials.filter((t) => matchId(t.task));
const excluded = trials.filter((t) => !matchId(t.task));

const summary = CONFIGS.map((c) => {
  const ts = inScope.filter((t) => t.config === c);
  const all = ts.flatMap((t) => t.calls);
  const passed = ts.filter((t) => t.passed).length;
  const sum = (f: (x: Call) => number) => all.reduce((s, x) => s + f(x), 0);
  const prompt = sum((x) => x.input + x.cacheRead + x.cacheWrite);
  const covered = new Set(ts.map((t) => matchId(t.task)));
  return {
    config: c, trials: ts.length, passed, total: heldIds.length, missing: heldIds.filter((id) => !covered.has(id)),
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

const per = heldIds.map((id) => {
  const row = CONFIGS.map((c) => {
    const t = inScope.find((x) => x.config === c && matchId(x.task) === id);
    return t ? `${t.passed == null ? "?" : t.passed ? "pass" : "fail"} ${usd(t.calls.reduce((s, x) => s + x.cost, 0))}` : "**MISSING**";
  });
  return `| \`${id}\` | ${row.join(" | ")} |`;
});
const worse = heldIds.filter((id) => {
  const a = inScope.find((x) => x.config === "A" && matchId(x.task) === id);
  const b = inScope.find((x) => x.config === "Best" && matchId(x.task) === id);
  return a?.passed && b && !b.passed;
});

const S = Object.fromEntries(summary.map((s) => [s.config, s]));
const md = `# RESULTS — A, B and Best on the held-out tasks

Generated by \`node scripts/build-results.ts\` from \`${RUNS}/\` and \`${HELD}\` only. Do not edit by hand.
${heldIds.length === 0 ? "\n> **No held-out ids yet.** HELDOUT.md has no task ids, so there is nothing to report. No numbers below are results.\n" : ""}
| Figure | A (pinned strongest) | B (pinned cheapest) | Best (plugin) |
|---|---|---|---|
| Tasks passed / held-out total | ${summary.map((s) => `${s.passed} / ${s.total}`).join(" | ")} |
| Trials found (missing ids) | ${summary.map((s) => `${s.trials} (${s.missing.length})`).join(" | ")} |
| Total cost | ${summary.map((s) => usd(s.cost)).join(" | ")} |
| Cost per passed task | ${summary.map((s) => (s.passed ? usd(s.cost / s.passed) : "— (0 passed)")).join(" | ")} |
| … of which cached input / passed | ${summary.map((s) => (s.passed ? usd(s.cached / s.passed) : "—")).join(" | ")} |
| … of which uncached input / passed | ${summary.map((s) => (s.passed ? usd(s.uncached / s.passed) : "—")).join(" | ")} |
| … of which output / passed | ${summary.map((s) => (s.passed ? usd(s.out / s.passed) : "—")).join(" | ")} |
| Cache hit rate (cache read ÷ all prompt tokens) | ${summary.map((s) => (s.cacheHit == null ? "—" : (s.cacheHit * 100).toFixed(1) + "%")).join(" | ")} |
| Median latency per LLM call | ${summary.map((s) => (s.medLatency == null ? "—" : (s.medLatency / 1000).toFixed(1) + " s")).join(" | ")} |
| Median wall-clock per task (agent execution) | ${summary.map((s) => (s.medWall == null ? "—" : (s.medWall / 60).toFixed(1) + " min")).join(" | ")} |
| Model/effort switches (all tasks) | ${summary.map((s) => s.switches).join(" | ")} |

## Where Best did worse than A
${worse.length ? worse.map((id) => `- \`${id}\`: A passed, Best failed.`).join("\n") : heldIds.length ? "- No task that A passed was failed by Best." : "- Not yet measured."}
${S.A && S.Best && S.A.passed > S.Best.passed ? `- Best passed ${S.A.passed - S.Best.passed} fewer tasks than A overall.` : ""}
${S.A && S.Best && S.Best.medLatency != null && S.A.medLatency != null && S.Best.medLatency > S.A.medLatency ? "- Best's median call latency was higher than A's." : ""}

## Per task (outcome, cost)
| Task id | A | B | Best |
|---|---|---|---|
${per.join("\n") || "| — | — | — | — |"}

## How each figure is computed
- **Passed**: Harbor \`verifier_result.rewards.reward >= 1\` in each trial's \`result.json\`.
- **Cost**: sum of \`usage.cost\` of every assistant message and every \`usage\` entry (sub-agents) in the trial's Pi session files. Pi computes it from the provider-reported token counts × Pi 1.8.0's price catalogue; split as cached input = \`cost.cacheRead\`, uncached input = \`cost.input + cost.cacheWrite\`, output = \`cost.output\`.
- **Cache hit rate**: Σ cacheRead ÷ Σ (input + cacheRead + cacheWrite).
- **Latency per call**: session entry time (response persisted) − assistant \`message.timestamp\` (request start).
- **Wall-clock**: Harbor \`agent_execution.finished_at − started_at\`.
- **Switches**: consecutive main-session calls whose physical model or thinking level differ (read from the sessions, not from the plugin).
${excluded.length ? `\nExcluded (not in HELDOUT.md, so not reported): ${excluded.length} trial(s).` : ""}
`;
writeFileSync(OUT, md);
mkdirSync("results", { recursive: true });
writeFileSync("results/derived.json", JSON.stringify({ generated: new Date().toISOString(), heldIds, summary, trials: inScope.map((t) => ({ ...t, calls: t.calls.length })) }, null, 2));
console.log(`wrote ${OUT}: ${inScope.length} in-scope trials, ${excluded.length} excluded, ${heldIds.length} held-out ids`);
