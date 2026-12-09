#!/bin/bash
# Reward 1 if the fixture's own tests pass after the agent's change.
mkdir -p /logs/verifier
. ~/.nvm/nvm.sh 2>/dev/null || true
cd /app && if node test.js; then echo 1 > /logs/verifier/reward.txt; else echo 0 > /logs/verifier/reward.txt; fi
