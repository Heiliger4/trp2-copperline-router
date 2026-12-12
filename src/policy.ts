// The policy: turns an engine's ADVICE into a DECISION.
// Order of application (same order as the policy file and POLICY.md):
//   1 initial choice / step-up / step-down / engine-at-cold-cache
//   2 cost ceiling        3 latency target      4 clamp to ladder
//   5 FLOORS (always win; applied after the engine and after every other rule)
//   6 no-switch rules (hysteresis, max switches, payback) – never below a floor
// The engine's answer can only ever pick a rung inside [floor, top]. Task text reaches the engine
// as features, and can raise a floor (by naming a sensitive path) but never lower one.

import type { Policy, PolicyDecision, Rung, SessionFeatures, Suggestion, SwitchEstimate } from "./types.ts";

export function validatePolicy(raw: any): Policy {
  const errs: string[] = [];
  const need = (cond: boolean, msg: string) => {
    if (!cond) errs.push(msg);
  };
  need(typeof raw?.version === "string", "version must be a string");
  need(Array.isArray(raw?.ladder) && raw.ladder.length >= 2, "ladder needs at least 2 rungs");
  if (Array.isArray(raw?.ladder)) {
    raw.ladder.forEach((r: any, i: number) => {
      need(r.rung === i, `ladder[${i}].rung must equal ${i} (rungs are ordered cheapest first)`);
      need(typeof r.model === "string" && r.model.includes("/"), `ladder[${i}].model must be provider/id`);
    });
  }
  need(typeof raw?.pinned_model === "string", "pinned_model required");
  need(typeof raw?.cost_ceiling_per_task_usd === "number", "cost_ceiling_per_task_usd must be a number");
  need(typeof raw?.latency_target_ms === "number", "latency_target_ms must be a number");
  need(Array.isArray(raw?.floors), "floors must be a list");
  for (const k of ["step_up", "step_down", "no_switch", "subtasks"]) need(typeof raw?.[k] === "object", `${k} section required`);
  if (errs.length) throw new Error("Invalid routing policy:\n - " + errs.join("\n - "));
  return raw as Policy;
}

/** Glob match for floor paths: supports **, * and ?. Case-insensitive. */
export function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        re += ".*";
        i++;
        if (glob[i + 1] === "/") i++;
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^" + re + "$", "i");
}

/** Which floors does this path (or a path-like token in text) trigger? */
export function floorsForPath(policy: Policy, path: string): string[] {
  const norm = "/" + path.replace(/^\.?\//, "").replace(/\\/g, "/");
  const hits: string[] = [];
  policy.floors.forEach((f, i) => {
    if (f.paths.some((g) => globToRegExp(g).test(norm) || globToRegExp(g).test(norm + "/x"))) hits.push(floorId(f, i));
  });
  return hits;
}

export function floorId(f: { paths: string[] }, i: number) {
  return `floor#${i}(${f.paths[0]})`;
}

export function floorRung(policy: Policy, touched: string[]): { rung: number; reasons: string[] } {
  let rung = 0;
  const reasons: string[] = [];
  policy.floors.forEach((f, i) => {
    const id = floorId(f, i);
    if (touched.includes(id)) {
      reasons.push(`${f.paths[0]} → at least rung ${f.min_rung} (${f.why})`);
      rung = Math.max(rung, f.min_rung);
    }
  });
  return { rung, reasons };
}

export interface PolicyContext {
  current: Rung | null;
  spentUsd: number;
  callsSinceSwitch: number;
  switches: number;
  medianLatencyMs: number | null;
  currentCacheWarm: boolean;
  /** Prices a candidate move before the policy accepts it. */
  estimate: (from: Rung, to: Rung) => SwitchEstimate;
}

export function decide(policy: Policy, f: SessionFeatures, advice: Suggestion | null, pc: PolicyContext): PolicyDecision & { estimate: SwitchEstimate | null } {
  const top = policy.ladder.length - 1;
  const evaluated: string[] = [];
  const cur = pc.current;
  let target: number;
  let rule: string;

  // 1. base choice
  if (!cur) {
    target = advice ? advice.rung : policy.default_rung;
    rule = advice ? "initial:engine_advice" : "initial:default_rung";
    evaluated.push(rule);
  } else {
    target = cur.rung;
    rule = "stay:no_signal";
    const up = stepUpSignal(policy, f);
    const down = stepDownSignal(policy, f);
    evaluated.push(`step_up?${up ?? "no"}`, `step_down?${down ?? "no"}`);
    if (up) {
      target = Math.max(cur.rung + 1, advice && advice.rung > cur.rung ? advice.rung : 0);
      target = Math.min(target, cur.rung + 1); // one rung at a time
      rule = `step_up:${up}`;
    } else if (down) {
      target = cur.rung - 1;
      rule = `step_down:${down}`;
    } else if (!pc.currentCacheWarm && advice && advice.rung !== cur.rung) {
      // The cache is already cold (idle gap, compaction, fresh start): the cheap moment to follow advice.
      target = advice.rung;
      rule = "engine_advice_at_cold_cache";
      evaluated.push(rule);
    }
  }

  // 2. cost ceiling
  const ceil = policy.cost_ceiling_per_task_usd;
  if (pc.spentUsd >= ceil) {
    if (target > 0) {
      target = 0;
      rule = "ceiling:exceeded_step_to_cheapest";
    }
    evaluated.push("ceiling:exceeded");
  } else if (pc.spentUsd >= 0.8 * ceil && cur && target > cur.rung) {
    target = cur.rung;
    rule = "ceiling:80pct_no_step_up";
    evaluated.push(rule);
  }

  // 3. latency target: above target, do not raise effort on the same model
  if (cur && pc.medianLatencyMs != null && pc.medianLatencyMs > policy.latency_target_ms && target > cur.rung) {
    const t = policy.ladder[Math.min(target, top)];
    if (t.model === cur.model) {
      target = cur.rung;
      rule = "latency:hold_effort";
      evaluated.push(rule);
    }
  }

  // 4. clamp
  if (cur && target > top && rule.startsWith("step_up:")) rule = `stay:already_top_rung(${rule.slice(8)})`;
  target = Math.max(0, Math.min(top, target));

  // 5. floors – after everything the engine or signals said
  const floor = floorRung(policy, f.sensitiveTouched);
  evaluated.push(`floor=${floor.rung}`);
  let floorForced = false;
  if (target < floor.rung) {
    target = floor.rung;
    rule = `floor:min_rung_${floor.rung}`;
    floorForced = !cur || cur.rung < floor.rung;
  }

  // 6. no-switch rules (never push below the floor)
  let estimate: SwitchEstimate | null = null;
  if (cur && target !== cur.rung) {
    const to = policy.ladder[target];
    estimate = pc.estimate(cur, to);
    const ns = policy.no_switch;
    const mustMove = floorForced || cur.rung < floor.rung;
    if (!mustMove) {
      if (pc.switches >= ns.max_switches_per_task) {
        evaluated.push("no_switch:max_switches");
        target = cur.rung;
        rule = "no_switch:max_switches";
      } else if (pc.callsSinceSwitch < ns.min_calls_between_switches) {
        evaluated.push("no_switch:hysteresis");
        target = cur.rung;
        rule = "no_switch:hysteresis";
      } else if (target < cur.rung && !rule.startsWith("ceiling") && policy.ladder[target].model !== cur.model) {
        // Payback only applies when the cheaper rung is a different model: it has to rebuild the cache. A step down
        // between two efforts of the SAME model has no price difference, so "payback" can never be positive and the
        // test would block every such step down forever (v1.3 bug: it kept effort at "high" for 100+ calls).
        const pb = estimate.paybackCalls;
        const limit = policy.step_down.only_if_switch_pays_back_within_calls;
        evaluated.push(`payback=${pb ?? "never"}/${limit}`);
        if (pb === null || pb > limit) {
          target = cur.rung;
          rule = "no_switch:does_not_pay_back";
        }
      }
    }
  }

  const to = policy.ladder[target];
  const switched = !!cur && to.rung !== cur.rung;
  const kind: PolicyDecision["kind"] = !cur ? "initial" : !switched ? "none" : to.model === cur.model ? "effort" : "model";
  return {
    from: cur,
    to,
    ruleFired: rule,
    rulesEvaluated: evaluated,
    floorRung: floor.rung,
    floorReasons: floor.reasons,
    switched,
    kind,
    plain: plainSentence(cur, to, rule, floor.reasons, estimate, advice),
    estimate,
  };
}

export function stepUpSignal(policy: Policy, f: SessionFeatures): string | null {
  const s = policy.step_up;
  if (f.failedCommandsInARow >= s.failed_commands_in_a_row) return `failed_commands_in_a_row(${f.failedCommandsInARow})`;
  if (s.failing_tests_after_edit && f.testsFailing && f.filesTouched > 0) return "failing_tests_after_edit";
  if (f.maxSameFileEdits >= s.same_file_edits) return `same_file_edits(${f.maxSameFileEdits})`;
  if (f.turnsWithoutProgress >= s.turns_without_progress) return `turns_without_progress(${f.turnsWithoutProgress})`;
  return null;
}

export function stepDownSignal(policy: Policy, f: SessionFeatures): string | null {
  const s = policy.step_down;
  if (s.after_tests_pass && f.testsPassedAfterFailing) return "tests_pass_after_failing";
  if (f.cleanTurns >= s.clean_turns) return `clean_turns(${f.cleanTurns})`;
  return null;
}

const usd = (x: number) => "$" + x.toFixed(4);

export function plainSentence(cur: Rung | null, to: Rung, rule: string, floorReasons: string[], est: SwitchEstimate | null, advice: Suggestion | null): string {
  const name = (r: Rung) => `${r.name} (${r.model}, effort ${r.effort})`;
  const why: Record<string, string> = {
    "initial:engine_advice": `the engine rated the task (confidence ${advice?.confidence.toFixed(2)}: ${advice?.rationale})`,
    "initial:default_rung": "the engine gave no usable advice, so the policy's default applies",
    "stay:no_signal": "nothing in the session asked for a change",
    engine_advice_at_cold_cache: "the cache was already cold, so following the engine's advice cost nothing extra",
    "ceiling:exceeded_step_to_cheapest": "the task passed its cost ceiling",
    "ceiling:80pct_no_step_up": "the task has used 80% of its cost ceiling, so no stepping up",
    "latency:hold_effort": "calls are already slower than the latency target",
    "no_switch:max_switches": "the task already used its maximum number of switches",
    "no_switch:hysteresis": "the last switch was too recent",
    "no_switch:does_not_pay_back": `the cheaper model would not earn back the cache it throws away soon enough (payback ${est?.paybackCalls ?? "never"} calls)`,
  };
  let reason = why[rule];
  if (!reason && rule.startsWith("step_up:")) reason = `the session showed trouble: ${rule.slice(8)}`;
  if (!reason && rule.startsWith("step_down:")) reason = `the session recovered: ${rule.slice(10)}`;
  if (!reason && rule.startsWith("floor:")) reason = `sensitive work sets a minimum: ${floorReasons.join("; ")}`;
  reason ??= rule;
  const price = est && est.switch ? ` Priced first: staying ${usd(est.stay.costUsd)} vs switching ${usd(est.switch.costUsd)} for the next call.` : "";
  if (!cur) return `Started on ${name(to)} because ${reason}.`;
  if (cur.rung === to.rung) return `Stayed on ${name(to)} because ${reason}.${price}`;
  return `Moved ${to.rung > cur.rung ? "up" : "down"} from ${name(cur)} to ${name(to)} because ${reason}.${price}`;
}
