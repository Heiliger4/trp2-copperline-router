#!/usr/bin/env bash
# Fails if any run/trace file contains something shaped like a provider key, or any value from ~/.trp-keys.env.
set -uo pipefail
DIR="${1:-.}"; KEYS="${KEYS_FILE:-$HOME/.trp-keys.env}"; bad=0
if grep -rIlE 'sk-ant-[A-Za-z0-9_-]{20,}|sk-(proj-)?[A-Za-z0-9_-]{32,}|sk-or-v1-[a-f0-9]{32,}' "$DIR" --exclude-dir=node_modules 2>/dev/null; then bad=1; fi
if [ -f "$KEYS" ]; then
  while IFS='=' read -r k v; do v="${v%\"}"; v="${v#\"}"; [ ${#v} -ge 16 ] && grep -rIlF -- "$v" "$DIR" --exclude-dir=node_modules 2>/dev/null && bad=1; done < <(grep -E '^[A-Z_]+=' "$KEYS")
fi
[ $bad = 0 ] && echo "no secrets found in $DIR" || { echo "SECRET FOUND in the files above — do not commit"; exit 1; }
