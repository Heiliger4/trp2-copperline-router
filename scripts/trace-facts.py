#!/usr/bin/env python3
"""Facts read from the Best decision records of finished held-out runs (runs/Best/*/*/agent/pi/copperline/*.decisions.jsonl).
Everything FAILURES.md, CLAIMS.md and KNOWN_GAPS.md say about the router's behaviour on real runs comes from here.
  python3 scripts/trace-facts.py
"""
import collections, datetime, glob, json, os, statistics as st

def ts(s): return datetime.datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()

per_version = collections.defaultdict(lambda: collections.Counter())
est_all, est_switch = [], []
warm_ok = warm_n = 0
s2 = []
runs = 0
for t in sorted(glob.glob("runs/Best/*/*/")):
    if not os.path.exists(t + "result.json"): continue
    x = json.load(open(t + "result.json"))
    if not (x.get("verifier_result") or {}).get("rewards"): continue
    for f in glob.glob(t + "agent/pi/copperline/*.decisions.jsonl"):
        runs += 1
        recs = [json.loads(l) for l in open(f) if l.strip()]
        prev = None
        top_calls = 0
        first_up = None
        for r in recs:
            if r["type"] == "cache_reset":
                per_version["all"]["cache_reset_records"] += 1; prev = None
            if r["type"] == "gemini_signature_patch":
                per_version["all"]["gemini_signature_patch_records"] += 1
            if r["type"] != "decision": continue
            v = str(r.get("policy_version"))
            c = per_version[v]
            c["decisions"] += 1
            if r.get("level") == "subtask": c["subtask_decisions"] += 1
            p = r["policy"]; a = r.get("actual") or {}; u = a.get("usage") or {}
            if p.get("floor_rung", 0) > 0: c["floor_active_decisions"] += 1
            if p["to"]["rung"] < p.get("floor_rung", 0): c["rung_below_floor"] += 1
            if p.get("switched"): c["switches"] += 1
            if p["rule_fired"].startswith("step_up") and first_up is None: first_up = r["seq"]; c["first_step_up_call_sum"] += r["seq"]; c["runs_with_step_up"] += 1
            if p["rule_fired"].startswith("step_down") and p.get("switched"): c["step_downs_that_switched"] += 1
            if p["rule_fired"].startswith("step_up") and p.get("switched"): c["step_ups_that_switched"] += 1
            if p["rule_fired"] == "stay:already_top_rung": c["already_top_rung_calls"] += 1
            if "gemini" in str(a.get("model", "")): c["gemini_calls"] += 1
            if "nemotron" in str(a.get("model", "")): c["nemotron_calls"] += 1
            ec = r.get("estimate_check") or {}
            if ec.get("predicted_cost_usd") and ec.get("actual_cost_usd") and "compaction_after_route" not in json.dumps(r):
                e = abs(ec["predicted_cost_usd"] - ec["actual_cost_usd"]) / max(ec["actual_cost_usd"], 1e-9)
                est_all.append(e)
                if p.get("switched"): est_switch.append(e)
            if ec.get("predicted_cached_tokens") is not None and ec.get("actual_cached_tokens") is not None:
                warm_n += 1; warm_ok += (ec["predicted_cached_tokens"] > 0) == (ec["actual_cached_tokens"] > 0)
            m = a.get("model"); cur = (m, u.get("cacheRead", 0), ts(r["ts"]))
            # scenario S2: same model, inside its cache lifetime, no compaction, no switch: cacheRead drops from >0 to 0
            if prev and prev[0] == m and prev[1] > 0 and u.get("cacheRead", 0) == 0 and not p.get("switched") and cur[2] - prev[2] < 300:
                s2.append((v, m)); c["s2_cache_drops"] += 1
            prev = cur

def q(x): return f"median {st.median(x)*100:.0f}%, mean {st.mean(x)*100:.0f}%, n={len(x)}" if x else "n=0"
print("finished Best runs with decision records:", runs)
for v, c in sorted(per_version.items()): print(v, dict(c))
print("cost-estimate error, all calls:", q(est_all))
print("cost-estimate error, switch calls:", q(est_switch))
print(f"warm/cold (cached > 0) predicted correctly: {warm_ok} / {warm_n}")
print("scenario S2 events:", len(s2), dict(collections.Counter(s2)))
