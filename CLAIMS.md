# CLAIMS

Each claim, its confidence, and the file that backs it. **No claim here is about savings or pass rates on real tasks**: the held-out runs haven't been made (KNOWN_GAPS G0). Confidence: *high* = directly shown by the cited evidence; *medium* = shown, but only with the mock provider or on few cases; *low* = argued, not shown.

| # | Claim | Confidence | Evidence |
|---|---|---|---|
| C1 | The policy is separate from the engines: engines return advice (rung, confidence), and the policy decides. Swapping engines changes no policy code. | high | `src/types.ts Engine`, `src/policy.ts decide`; `evidence/e2e/rules` vs `evidence/e2e/logistic` (same policy, different engine) |
| C2 | Floors hold after the engine's answer, including against ticket text and in sub-tasks. | high (code + tests); medium (runs) | unit tests "floors hold…", "prompt injection…", "floors also beat…"; `evidence/e2e/floor-payments` (all calls rung ≥ 2, sub-task floor 2) |
| C3 | Two engines use no LLM (rules, logistic); a third calls a hosted classifier (Jev). | high for the code; **the Jev path never ran** | `src/engines/*`; KNOWN_GAPS G7 |
| C4 | Every switch is priced before it happens (stay vs switch), and reported usage is logged next to the estimate. | high | every `decision` record: `estimate.stay`, `estimate.switch`, `actual.usage`, `estimate_check` |
| C5 | Against the mock provider, switch estimates matched reported cost within 0.2% (n = 9), and warm/cold was predicted right on 33/33 checkable calls. | medium (mock only) | `evidence/e2e/*/pi/copperline/*.decisions.jsonl`, `estimate_check`; method in DESIGN.md |
| C6 | Switching a 60k-token warm session to a model at 1/5 of the price makes the next call 5× dearer at read 0.05× / write 1.25×. | high (arithmetic) | unit test "brief's worked example" |
| C7 | A model change takes effect at the next LLM call, both via `pi.setModel()` mid-run and via virtual-model routing. | high | `evidence/e2e/setmodel-probe`; `routed_model_matches: true` on every routed call in `evidence/` |
| C8 | Two routing levels: between calls (full Pi context, untouched) and sub-tasks (written spec only, fresh `pi` process). | high | `src/index.ts`, `src/subtask.ts`; `level: "subtask"` records with `context_received` |
| C9 | Compaction is treated as a cache reset, including Pi's compact-after-route timing. | medium (one forced pattern) | `evidence/e2e/compaction`; KNOWN_GAPS G5 |
| C10 | The plugin was loaded and routed inside a Harbor 0.28.0 run with Pi 1.8.0. | high | `evidence/harbor-smoke/*/…/agent/pi/copperline/*.decisions.jsonl` (`plugin_loaded`, `pi_version 1.8.0`) |
| C11 | `/route off` pins Pi to the configuration-A model, and the engineer sees a receipt for every task. | medium: receipt shown in every run; `/route off` code-reviewed but **not exercised in an interactive session** | `src/index.ts pinOff`; `*.receipt.txt` in `evidence/` |
| C12 | Harbor's `cost_usd` under-counts sub-agent cost (Pi `usage` entries). | medium (one run) | `evidence/harbor-smoke`: `result.json` 0.01888 vs session total 0.0220 |
| C13 | Routing will save money on Copperline's work. | **low: not shown.** No held-out runs. | none yet (G0) |
