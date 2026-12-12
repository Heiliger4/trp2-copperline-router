#!/usr/bin/env python3
"""Fail (exit 1) if any API key could be published.
Checks every file in the repository (except node_modules and .git) for (a) the exact key values in ~/.trp-keys.env and
(b) common key formats. Prints file names only, never the key. Run before every commit; the git pre-commit hook does."""
import os, re, subprocess, sys
root = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip() or "."
os.chdir(root)
values = {}
p = os.path.expanduser(os.environ.get("KEYS_FILE", "~/.trp-keys.env"))
if os.path.exists(p):
    for line in open(p):
        if "=" in line:
            k, v = line.rstrip("\n").split("=", 1)
            if len(v) >= 12: values[k] = v
bad = []
for k, v in values.items():
    r = subprocess.run(["grep", "-rlF", "--exclude-dir=node_modules", "--exclude-dir=.git", "--", v, "."], capture_output=True, text=True)
    for f in filter(None, r.stdout.split("\n")): bad.append((k, f))
pat = r"AIza[0-9A-Za-z_-]{30,}|nvapi-[0-9A-Za-z_-]{30,}|sk-or-v1-[0-9a-f]{20,}|sk-ant-[0-9A-Za-z_-]{20,}|LLM_[0-9]{10,}_[0-9A-Za-z]{10,}|ghp_[0-9A-Za-z]{30,}"
r = subprocess.run(["grep", "-rIlE", "--exclude-dir=node_modules", "--exclude-dir=.git", "--exclude=scan-keys.py", "--exclude=check-no-secrets.sh", "--", pat, "."], capture_output=True, text=True)
for f in filter(None, r.stdout.split("\n")): bad.append(("key-shaped string", f))
if bad:
    print("KEY FOUND, do not commit or push:"); [print("  ", k, "in", f) for k, f in bad]; sys.exit(1)
print(f"no API key found: checked {len(values)} key value(s) from the keys file and the common key formats")
