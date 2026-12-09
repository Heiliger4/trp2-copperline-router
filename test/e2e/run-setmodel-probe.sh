#!/usr/bin/env bash
# Runs Pi pinned to mock/cheap with ONLY the probe extension; the mock log shows the model of each request.
set -euo pipefail
REPO="$(cd "$(dirname "$0")/../.." && pwd)"; OUT="$(mkdir -p "$1" && cd "$1" && pwd)"
docker run --rm --network none -u "$(id -u):$(id -g)" -e HOME=/tmp/home -e IDLE_S=0 -v "$REPO":/plugin:ro -v "$OUT":/out copperline-pi:1.8.0 bash -c '
  mkdir -p /tmp/home/.pi/agent /tmp/ws && cp /plugin/test/e2e/models.mock.json /tmp/home/.pi/agent/models.json
  cp -r /plugin/test/e2e/fixture/. /tmp/ws/ && cd /tmp/ws
  MOCK_LOG=/out/mock-requests.jsonl node /plugin/test/e2e/mock-provider.mjs 2>/out/mock.log & sleep 1
  pi --print --mode json --no-session -e /plugin/test/e2e/setmodel-probe.ts --provider mock --model cheap "Fix the rounding bug in calc.js" > /out/pi-events.jsonl 2>/out/pi-stderr.txt || true'
echo "done → $OUT"
