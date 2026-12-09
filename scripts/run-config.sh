#!/usr/bin/env bash
# Run ONE configuration through Harbor on a list of task ids.
#
#   scripts/run-config.sh A    HELDOUT.md            # Pi pinned to the strongest pool model (default effort)
#   scripts/run-config.sh B    HELDOUT.md            # Pi pinned to the cheapest pool model
#   scripts/run-config.sh Best HELDOUT.md [engine]   # Pi + this plugin, engine from the policy unless given
#   scripts/run-config.sh Best tuning-ids.txt logistic   # tuning runs go to runs-tuning/, never runs/
#
# Keys are read from ~/.trp-keys.env (chmod 600) and passed ONLY into the task containers.
# Pi runs inside Harbor's Docker task containers, never on this host.
set -euo pipefail
CONFIG="${1:?A | B | Best}"; IDS_FILE="${2:?file with task ids}"; ENGINE="${3:-}"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
DATASET="${DATASET:-ibragim-badertdinov/swe-rebench-07-2026}"   # override if the program team names another
PI_VERSION="1.8.0"
KEYS="${KEYS_FILE:-$HOME/.trp-keys.env}"
STRONG="anthropic/claude-sonnet-5-5"   # = policy pinned_model (configuration A)
CHEAP="anthropic/claude-haiku-5-5"     # = policy ladder rung 0  (configuration B)
CONCURRENCY="${CONCURRENCY:-2}"

[ -f "$KEYS" ] || { echo "Missing $KEYS (lines like ANTHROPIC_API_KEY=...)"; exit 1; }
set -a; . "$KEYS"; set +a
OUTROOT="runs"; [[ "$IDS_FILE" == *HELDOUT* ]] || OUTROOT="runs-tuning"

# Task ids: any line containing an id in backticks, or a bare "- id" bullet.
mapfile -t IDS < <( { grep -oE '`[^`]+`' "$IDS_FILE" | tr -d '`'; grep -E '^\s*[-*]\s+`?[A-Za-z0-9_.\/-]+`?\s*$' "$IDS_FILE" | sed -E 's/^\s*[-*]\s+//; s/`//g'; } \
  | grep -E '^[A-Za-z0-9][A-Za-z0-9_./-]*$' | grep -vE '\.(sh|ts|md|json|py)$' | sort -u )
[ "${#IDS[@]}" -gt 0 ] || { echo "No task ids found in $IDS_FILE"; exit 1; }
INCLUDE=(); for id in "${IDS[@]}"; do INCLUDE+=(-i "$id"); done
# Keys stay in this process's environment (exported above). Never pass them with --ae:
# Harbor writes --ae values into config.json/result.json. The Best adapter injects them at exec time.

JOB="$CONFIG-$(date -u +%Y%m%dT%H%M%SZ)"
case "$CONFIG" in
  A)    AGENT=(-a pi -m "$STRONG") ;;
  B)    AGENT=(-a pi -m "$CHEAP") ;;
  Best) export PYTHONPATH="$REPO${PYTHONPATH:+:$PYTHONPATH}"
        AGENT=(-a copperline_harbor.copperline_pi:CopperlinePi -m copperline/auto --skip-credential-checks)
        [ -n "$ENGINE" ] && AGENT+=(--ae "COPPERLINE_ENGINE=$ENGINE") ;;
  *) echo "config must be A, B or Best"; exit 1 ;;
esac
mkdir -p "$OUTROOT/$CONFIG"
echo "{\"config\":\"$CONFIG\",\"dataset\":\"$DATASET\",\"ids_file\":\"$IDS_FILE\",\"n_ids\":${#IDS[@]},\"engine\":\"${ENGINE:-policy-default}\",\"pi\":\"$PI_VERSION\",\"harbor\":\"$(harbor --version)\",\"started\":\"$(date -u +%FT%TZ)\"}" > "$OUTROOT/$CONFIG/$JOB.meta.json"
harbor run -d "$DATASET" "${INCLUDE[@]}" "${AGENT[@]}" --ak "version=$PI_VERSION" \
  -o "$OUTROOT/$CONFIG" --job-name "$JOB" -n "$CONCURRENCY"
scripts/check-no-secrets.sh "$OUTROOT/$CONFIG/$JOB"
echo "Done: $OUTROOT/$CONFIG/$JOB   → next: node scripts/build-results.ts"
