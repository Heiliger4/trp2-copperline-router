"""Pull every number the report charts use out of evidence/ (and the cost model). No hand-typed data."""
import json, glob, os, sys
R = sys.argv[1]
def recs(run):
    f = glob.glob(f"{R}/evidence/e2e/{run}/pi/copperline/*.decisions.jsonl")[0]
    return [json.loads(l) for l in open(f)]
def calls(run):
    out = []
    for r in recs(run):
        if r["type"] == "decision" and r["level"] == "call":
            u = r["actual"]["usage"]
            out.append(dict(seq=r["seq"], rung=r["policy"]["to"]["rung"], model=r["policy"]["to"]["model"], effort=r["policy"]["to"]["effort"],
                rule=r["policy"]["rule_fired"], switched=r["policy"]["switched"], kind=r["policy"]["kind"], floor=r["policy"]["floor_rung"],
                cached=u["cacheRead"], uncached=u["input"] + u["cacheWrite"], cost=r["actual"]["cost"]["total"],
                est=r.get("estimate_check", {}), car=bool(r.get("compaction_after_route")), call_index=r["call_index"], plain=r["plain"]))
        elif r["type"] == "decision" and r["level"] == "subtask":
            out.append(dict(seq=r["seq"], subtask=True, rung=r["policy"]["to"]["rung"], model=r["policy"]["to"]["model"], floor=r["policy"]["floor_rung"], rule=r["policy"]["rule_fired"]))
        elif r["type"] == "cache_reset":
            out.append(dict(reset=True, applies_to=r["applies_to"], tokens_before=r["tokens_before"]))
    return out
data = {run: calls(run) for run in ["rules", "logistic", "floor-payments", "injection", "compaction"]}
# estimate vs reported, all e2e calls
est = []
for run, cs in data.items():
    for c in cs:
        if c.get("est") and c["est"].get("actual_cost_usd"):
            est.append(dict(run=run, pred=c["est"]["predicted_cost_usd"], act=c["est"]["actual_cost_usd"], switched=c["switched"], first=c["call_index"] == 0, car=c["car"]))
data["estimates"] = est
probe = [json.loads(l) for l in open(f"{R}/evidence/e2e/setmodel-probe/mock-requests.jsonl")]
data["probe"] = dict(set=json.loads(open(f"{R}/evidence/e2e/setmodel-probe/setmodel-probe.jsonl").readline()), requests=[dict(at=p["at"], model=p["model"]) for p in probe[:3]])
h = glob.glob(f"{R}/evidence/harbor-smoke/smoke-mock/*/result.json")[0]
hr = json.load(open(h))
rc = json.load(open(glob.glob(f"{R}/evidence/harbor-smoke/smoke-mock/*/agent/pi/copperline/*.receipt.json")[0]))
data["harbor"] = dict(reward=hr["verifier_result"]["rewards"]["reward"], harbor_cost=hr["agent_result"]["cost_usd"], receipt=rc,
                      setup_min=(json.loads(json.dumps(hr))["agent_setup"]), exec=hr["agent_execution"])
json.dump(data, open(sys.argv[2], "w"), indent=1)
print("ok", {k: len(v) if isinstance(v, list) else "obj" for k, v in data.items()})
