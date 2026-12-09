#!/usr/bin/env bash
# One command: install the plugin into the pinned Pi version (1.8.0) as a Pi package.
# Run it INSIDE the container/VM where Pi runs (never where your own credentials sit).
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
command -v pi >/dev/null && [ "$(pi --version)" = "1.8.0" ] || npm install -g --ignore-scripts @earendil-works/pi-coding-agent@1.8.0
(cd "$REPO" && npm ci --ignore-scripts --omit=dev)
pi install "$REPO"
echo "Installed. Start with:  pi --model copperline/auto      Turn off with:  /route off"
