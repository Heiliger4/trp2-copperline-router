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
STRONG="google/gemini-3.5-flash-lite"   # = policy pinned_model (configuration A): expensive model, Google
CHEAP="nvidia/nemotron-3.5-lightning-30b-a3b"     # = policy ladder rung 0 (configuration B): cheap model, NVIDIA
CONCURRENCY="${CONCURRENCY:-2}"

[ -f "$KEYS" ] || { echo "Missing $KEYS (lines like GEMINI_API_KEY=... and NVIDIA_API_KEY=...)"; exit 1; }
set -a; . "$KEYS"; set +a
OUTROOT="runs"; [[ "$IDS_FILE" == *HELDOUT* ]] || OUTROOT="runs-tuning"

# Task ids: any line containing an id in backticks, or a bare "- id" bullet.
mapfile -t IDS < <( { sed -nE 's/^([A-Za-z0-9][A-Za-z0-9_.-]*):[[:space:]]*https?:.*/\1/p' "$IDS_FILE"; grep -oE '`[^`]+`' "$IDS_FILE" | tr -d '`'; grep -E '^\s*[-*]\s+`?[A-Za-z0-9_.\/-]+`?\s*$' "$IDS_FILE" | sed -E 's/^\s*[-*]\s+//; s/`//g'; } \
  | grep -E '^[A-Za-z0-9][A-Za-z0-9_./-]*$' | grep -vE '\.(sh|ts|md|json|py)$' | sort -u )
[ "${#IDS[@]}" -gt 0 ] || { echo "No task ids found in $IDS_FILE"; exit 1; }
# Keys stay in this process's environment (exported above). Never pass them with --ae:
# Harbor writes --ae values into config.json/result.json. The Best adapter injects them at exec time.

JOB="$CONFIG-$(date -u +%Y%m%dT%H%M%SZ)"
case "$CONFIG" in
  A)    export PYTHONPATH="$REPO${PYTHONPATH:+:$PYTHONPATH}"; AGENT=(-a copperline_harbor.copperline_pi:PlainPi -m "$STRONG" --skip-credential-checks) ;;
  B)    export PYTHONPATH="$REPO${PYTHONPATH:+:$PYTHONPATH}"; AGENT=(-a copperline_harbor.copperline_pi:PlainPi -m "$CHEAP" --skip-credential-checks) ;;
  Best) export PYTHONPATH="$REPO${PYTHONPATH:+:$PYTHONPATH}"
        AGENT=(-a copperline_harbor.copperline_pi:CopperlinePi -m copperline/auto --skip-credential-checks)
        [ -n "$ENGINE" ] && AGENT+=(--ae "COPPERLINE_ENGINE=$ENGINE") ;;
  *) echo "config must be A, B or Best"; exit 1 ;;
esac
mkdir -p "$OUTROOT/$CONFIG"
echo "{\"config\":\"$CONFIG\",\"dataset\":\"$DATASET\",\"ids_file\":\"$IDS_FILE\",\"n_ids\":${#IDS[@]},\"engine\":\"${ENGINE:-policy-default}\",\"pi\":\"$PI_VERSION\",\"harbor\":\"$(harbor --version)\",\"started\":\"$(date -u +%FT%TZ)\"}" > "$OUTROOT/$CONFIG/$JOB.meta.json"
run_one() { # one Harbor job per held-out task: registry task swe-rebench/<id>
  id="$1"
  harbor run -t "swe-rebench/$id" "${AGENT[@]}" --ak "version=$PI_VERSION" \
    -o "$OUTROOT/$CONFIG" --job-name "$JOB-$id" -n 1 \
    --max-retries 3 --retry-include NetworkConnectionError ${HARBOR_EXTRA:-} || echo "FAILED: $id" >&2
}
export -f run_one; export CONFIG OUTROOT JOB PI_VERSION; export -a AGENT 2>/dev/null || true
for id in "${IDS[@]}"; do run_one "$id"; done
for d in "$OUTROOT/$CONFIG/$JOB"-*; do scripts/check-no-secrets.sh "$d"; done
echo "Done: $OUTROOT/$CONFIG/$JOB   → next: node scripts/build-results.ts"
