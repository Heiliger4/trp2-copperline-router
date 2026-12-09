#!/usr/bin/env bash
# End-to-end: real Pi 1.8.0 in Docker + this plugin + the scripted mock provider. No credentials anywhere.
# Usage: test/e2e/run-e2e.sh <out-dir> [extra pi args...]
set -euo pipefail
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="$(mkdir -p "$1" && cd "$1" && pwd)"; shift || true
ENGINE="${COPPERLINE_ENGINE:-rules}"
PROMPT="${PROMPT:-Fix the rounding bug in calc.js so that npm test passes. round2(1.005) should be 1.01.}"
MODELS_FILE="${MODELS_FILE:-models.mock.json}"
docker run --rm --network none -u "$(id -u):$(id -g)" -e HOME=/tmp/home \
  -e COPPERLINE_POLICY=/plugin/test/e2e/policy.mock.yaml -e COPPERLINE_ENGINE="$ENGINE" -e COPPERLINE_TASK_ID="${TASK_ID:-e2e-rounding}" \
  -e PI_SETTINGS="${PI_SETTINGS:-}" -e MODELS_FILE="$MODELS_FILE" -e IDLE_S="${IDLE_S:-25}" -e EFFORT_BREAKS_CACHE="${EFFORT_BREAKS_CACHE:-1}" \
  -v "$REPO":/plugin:ro -v "$OUT":/out copperline-pi:1.8.0 bash -c '
    set -e
    mkdir -p /tmp/home/.pi/agent /tmp/ws && cp /plugin/test/e2e/$MODELS_FILE /tmp/home/.pi/agent/models.json
    [ -n "${PI_SETTINGS:-}" ] && echo "$PI_SETTINGS" > /tmp/home/.pi/agent/settings.json
    cp -r /plugin/test/e2e/fixture/. /tmp/ws/ && cd /tmp/ws
    MOCK_LOG=/out/mock-requests.jsonl node /plugin/test/e2e/mock-provider.mjs 2>/out/mock.log &
    sleep 1
    pi --print --mode json --session-dir /out/pi/sessions -e /plugin/src/index.ts --provider copperline --model auto '"$*"' "'"$PROMPT"'" > /out/pi-events.jsonl 2>/out/pi-stderr.txt || echo "pi exit $?" >> /out/pi-stderr.txt
    cp /tmp/ws/calc.js /out/final-calc.js
  '
echo "done → $OUT"
