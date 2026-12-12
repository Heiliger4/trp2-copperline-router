#!/usr/bin/env python3
"""Classify every finished trial: 'complete' (the agent stopped by itself) or 'truncated' (the run ended because
the provider kept returning errors, e.g. Google 503 'high demand'). Reads Pi's session files; changes nothing."""
import glob, json, os, re, sys
rows = []
for t in sorted(glob.glob("runs/*/*/*/result.json")):
    d = os.path.dirname(t); cfg, job = t.split("/")[1], t.split("/")[2]
    x = json.load(open(t)); rw = ((x.get("verifier_result") or {}).get("rewards") or {}).get("reward")
    if rw is None: continue
    stops = []
    for f in glob.glob(d + "/agent/pi/sessions/*.jsonl"):
        for l in open(f):
            m = (json.loads(l).get("message") or {})
            if m.get("role") == "assistant": stops.append(m.get("stopReason"))
    tail = stops[-3:]
    kind = "truncated" if tail and all(s == "error" for s in tail) else "complete"
    codes = set(re.findall(r'\\"code\\": (\d{3})', open(d + "/agent/pi.txt").read())) if os.path.exists(d + "/agent/pi.txt") else set()
    rows.append((cfg, job.split("Z-", 1)[0][-6:], re.sub(r"^.*Z-", "", job)[:24], rw, kind, ",".join(sorted(codes))))
for r in rows: print(*r)
