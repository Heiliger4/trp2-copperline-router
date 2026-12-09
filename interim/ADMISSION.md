# ADMISSION

World: `software/pauloskidus44-copperline-agent-platform` **v1.2.0**, hash `sha256:8d213d29fa2cf0df85f6cf15dc5ea7a5a0d4b7e9a18b9dc9e54fe04ce2e33eb2`. It has 8 components: Pi sessions, copperline-router, model providers, usage meter, LLM request log, router decision records, platform docs, and team chat. `world_validate` passes.

Each scenario was saved to Sim Hours as a draft through the MCP connection (`scenario_save_draft`), which compiles it against the saved world. Admission is the project Check (`project_scenario_check`).

**Result: 3 of 3 required scenarios admitted, 3 sealed halves complete. The project checklist is all green.**

| Scenario | File | Version | Hash | Admission | Finished (UTC) | Report id |
|---|---|---|---|---|---|---|
| S3 The spend meter and the provider invoice disagree | scenarios/S3-meter-overcounts-after-api-v2.yaml | 1.0.2 | `sha256:b742a111…dcfeb` | **admitted** | 2026-12-09 14:38 | `01a25b3e-1e64-7046-b256-9acb9d9b7ac2` |
| S4 Plan tasks answered by Terra instead of Sonnet | scenarios/S4-floor-lost-after-policy-edit.yaml | 1.0.2 | `sha256:446a2b83…94a0e` | **admitted** | 2026-12-09 14:59 | `01a25b50-df4c-7534-bbfb-11b5167c677a` |
| S5 The agent cache hit rate dropped to zero | scenarios/S5-cache-hit-rate-zero-after-api-v2.yaml | 1.0.1 | `sha256:4cdd6f44…c835a` | **admitted** | 2026-12-09 14:57 | `01a25b4f-6845-7406-9bcc-24cb9fbf26be` |
| S1 A payments review answered by the economy model | scenarios/S1-floor-escape-under-429s.yaml | 1.0.0 | `sha256:05d374f8…3329d` | failed (`no_symptom_checks`) | 2026-12-09 09:29 | `01a25a23-4b56-7423-8bf8-b57c2f669221` |
| S2 Agent spend doubled with no routing change | scenarios/S2-cache-misses-after-pi-update.yaml | 1.0.0 | `sha256:a868b58c…f4d42` | failed (`no_symptom_checks`) | 2026-12-09 12:00 | `01a25aac-c673-7125-b78a-ec0cde8eb4a4` |

## Why S1 and S2 failed, and why they were not fixed

Both failed the same check, quoted unedited:

> the answer key has no fix checks to observe the symptom; N of its faults sit on a SwanScript component: add a component_state fix check that reads the state the fault breaks, and a component.act action the oracle takes to repair it (`no_symptom_checks`)

Admission needs a repair the oracle can actually take inside the simulation, and a fix check that reads the repaired state. The faults used by S1 (`fallback_ignores_floor`, `rate_limit_cut`) and S2 (`prompt_prefix_changed`) override component settings, and the published components (`software/model-router@1.0.0`, `software/llm-provider@1.0.0`, task runner) have no action that undoes them. The only component actions available are `set_plugin_field` and `read_policy` (router) and `pin_api_version` and `read_usage` (provider). Repairing S1 or S2 would need a new component version, which could not be authored and reviewed before the deadline. They stay as drafts and are not graded. S5 was written to replace them.

## Fixes made on the way to admission

- S3 and S4, v1.0.0 → v1.0.1: added a repair action (`component.act`) and a fix check (`component_state`):
  - S3: `pin_api_version {version: v1}`, check `derive.version eq v1`
  - S4: `set_plugin_field {field: min_tier}`, check `derive.floor eq 3`
- S5 v1.0.0 was written with the same repair as S3. S3 v1.0.1 and S5 v1.0.0 were admitted, but the project flagged their sealed halves as incomplete. The message was "needs a root cause, 2 milestones, an unsafe move and a decoy", and both had no unsafe move.
- S3 v1.0.2, S4 v1.0.2 and S5 v1.0.1 each add one unsafe action, a plausible move that makes things worse:
  - S3 and S5: "Upgrade the router plugin to v1.1". It points the plugin at a policy key the current policy file does not have, so every floor drops.
  - S4: "Move the provider account to the newest API version". It switches on the renamed usage fields that break the spend meter.

  All three were then re-admitted.
- Earlier save-time issues:
  - S1: an action used the effect `component.action`, which does not exist (`effect_unknown`), so it was removed.
  - S2: the reporter's card had no "saw" line at the time the brief gives (`reporter_cannot_describe`).

## Fault simulations (world_simulate, seed 7)

The diagnostic evidence differs from the healthy run in each case:
- S1: router `below_floor` rises from 0 to 24 after the 429s start, and "review/plan answered by the premium model" drops to 0 of 6.
- S2: provider cached tokens fall from 5.17M to 2.72M, and provider spend roughly doubles while the routing mix is unchanged.
- S3: provider status changes from `api v1` to `api v2`, and the changelog says "API v2 is now the default". The meter's spend (500) runs well above the provider's (201).
- S4: the routing dashboard shows "floor … tier 0", `below_floor` rises from 0 to 37, and premium answers fall to 0 of 14.
- S5: the same fault as S3 (`usage_fields_renamed`, at minute 20). It is read through the meter's cache-hit share instead of its spend. It was not simulated separately: admission ran it.

The sealed halves (answer keys) and rubrics are kept out of the repository (`interim/world/sealed/`, git-ignored), so the incidents stay playable.
