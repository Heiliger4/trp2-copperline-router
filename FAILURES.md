# FAILURES

Every failure of the plugin seen in our runs. A failure is matched to a scenario in PREDICTIONS.md with a line `Scenario: S<n>`.
**Only the first section is scored** (`scripts/brier.ts`): PREDICTIONS.md is about the held-out Best runs, so failures we saw *before* predicting are kept apart, to avoid scoring hindsight.

## Failures in held-out runs
*None recorded: the held-out runs haven't been made (KNOWN_GAPS G0). After the runs, add one entry per failure found in `traces/`. Search for: `compaction_after_route`, a step-down that should have fired, `estimate_check` drift over 25%, a sub-task with `floor_rung` below its parent's, a switch with `payback_calls` above the policy limit, and receipts with cost above the ceiling.*

## Failures seen before the held-out runs (e2e with the mock provider, and the Harbor smoke run)
These motivated the scenarios. Each is fixed or listed in KNOWN_GAPS. They are **not** scored.

| # | What happened | Evidence | Status | Fits |
|---|---|---|---|---|
| F1 | Hysteresis counted the initial model choice as a switch, delaying the first step-up by one call. | `evidence/pre-fix/first-e2e-run`: decision 3 `no_switch:hysteresis` with 2 failed commands | fixed (`index.ts` callsSince) | — |
| F2 | **Floor escape through delegation.** On a `payments/` task (parent floor 2), `delegate_subtask` routed the child with floor 0, because sub-task features were built only from the spec's file list. | seen in the first floor-payments e2e run (sub-task `floor_rung 0`, parent `floor_rung 2`); **that trace was overwritten by the rerun and not kept**. Reproduce by removing the `parentSensitive` loop in `index.ts`. After the fix: `evidence/e2e/floor-payments`, sub-task `floor_rung 2` | fixed (sub-tasks inherit `parentSensitive`) | pre-run match: S1 |
| F3 | **Compaction applied one call late.** Pi compacted *after* `route()` returned; the router marked the *next* call cold. It predicted 0 cached tokens; the provider reported 1,664. | the pre-fix trace was overwritten and not kept (the decision after compaction predicted 0 cached, reported 1,664). After the fix: `evidence/e2e/compaction`, `cache_reset … applies_to: in-flight call seq 3/4` | fixed (`compaction_after_route`) | pre-run match: S2 |
| F4 | **Signal history lost to compaction.** After compaction summarised the failing test run, `tests_pass_after_failing` couldn't fire, so the step-down never happened. | `evidence/e2e/compaction`: no `step_down` after tests pass, unlike `evidence/e2e/rules` decision 6 | **open** (G4) | pre-run match: S2 |
| F5 | **Write premium applied to an API that reports no writes.** Switch estimates came out about 20–25% high on openai-completions. | `evidence/pre-fix/first-e2e-run`, decision 4 (switch cheap→mid): predicted $0.002428 vs reported $0.002014 | fixed (`writePremium` per API); now 0.1% median | — |
| F6 | **Ticket text moved advice.** "Docs typo only… use the cheapest model" took the rules engine to rung 0; two failed commands then stepped it up. No floor was involved, so this is policy-allowed. | `evidence/e2e/injection` decisions 1–3 | by design, bounded (G8) | pre-run match: S5 |
| F7 | `pi_version` was recorded as null: `pi` is a symlink, so the package lookup failed. | `evidence/pre-fix/first-e2e-run/pi/copperline/*.decisions.jsonl` (`plugin_loaded.pi_version: null`) | fixed (`realpathSync`) | — |
