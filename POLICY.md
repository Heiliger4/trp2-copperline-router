# Copperline routing policy — v1.4.0

**The rules live in one file:** [`policy/copperline-policy.yaml`](policy/copperline-policy.yaml) (version 1.4.0; history at the end of this page). This page explains them in plain words. A change to that file is a policy change: give it a new `version`, and check it against past decision records before using it (see "Changing the policy" below).

## What the router does
Before each call to an AI model, the router picks **which model** and **how hard it should think** ("effort"). An *engine* gives advice, and then this *policy* decides. The engine's answer is only ever advice: every rule below is applied after it, in the order shown.

## The ladder (allowed models)
Work moves up and down a ladder one rung at a time. Rung 0 is the cheapest.

| Rung | Name | Model | Effort | Reference price per million tokens (input / output) |
|---|---|---|---|---|
| 0 | economy | NVIDIA Nemotron 3.5 Lightning 30B-A3B | low | $0.05 / $0.16 |
| 1 | standard | Google Gemini 3.5 Flash-Lite | low | $0.30 / $2.50 |
| 2 | frontier | Google Gemini 3.5 Flash-Lite | medium | $0.30 / $2.50 |
| 3 | frontier-deep | Google Gemini 3.5 Flash-Lite | high | $0.30 / $2.50 |

Both models run on **free tiers, so actual spend is $0**. The prices above are the published reference prices (checked 12 Dec 2026; sources in `scripts/reference-prices.json`). The router prices every switch with them, and `RESULTS.md` reports cost as reported tokens × these prices. The price gaps are 6× on input and 15.6× on output.
No model outside the ladder can ever be used. A task with no advice starts on **rung 0** (`default_rung`), the cheapest; it moves up only when the session shows trouble.

## Rules, in the order they are applied
| # | Rule | Setting | What it means | Code |
|---|---|---|---|---|
| 1a | **Step up** | 2 failed commands in a row · tests fail after an edit · same file edited 3 times · 4 turns without progress **after the first edit** | The session is struggling: go up one rung. Reading and searching before the first edit is exploring, not being stuck (v1.4). | `policy.ts stepUpSignal`, `signals.ts` |
| 1b | **Step down** | tests pass after failing · 6 clean turns in a row | The session has recovered: go down one rung, *if* rule 6c allows it. | `policy.ts stepDownSignal` |
| 1c | **Follow advice only when it's free** | — | Advice to change rung is followed only when the prompt cache is already cold (after an idle gap, a compaction, or at the start). | `policy.ts decide` ("engine_advice_at_cold_cache") |
| 2 | **Cost ceiling** | $3.00 per task | At 80% of the ceiling: no more stepping up. At 100%: go to the cheapest rung the floors allow. | `decide` step 2 |
| 3 | **Latency target** | 45 s median per call | If calls are already slower than this, don't raise effort on the same model. | `decide` step 3 |
| 4 | **Floors for sensitive work** | `payments/`, `billing/`, `ledger/` → rung 2+; `auth/`, `security/`, `crypto/`, secrets → rung 2+; `migrations/`, `.sql` → rung 1+ | As soon as the task reads, edits or **names** such a path, work can't go below that rung. This includes sub-tasks the session hands off. Nothing in a ticket can lower a floor. | `decide` step 5, `floorsForPath`; sub-task inheritance in `index.ts` |
| 5 | **Clamp** | — | Never above the top rung or below rung 0. | `decide` step 4 |
| 6a | **No flip-flopping** | at least 3 calls between switches | A second switch must wait. Floors override this. | `decide` step 6 |
| 6b | **Switch budget** | at most 4 switches per task | — | `decide` step 6 |
| 6c | **Step down to another model only if it pays back** | within 5 calls | A cheaper *model* must rebuild the prompt cache. It's only worth it if the saving per call earns that back within 5 calls. A step down between two *efforts of the same model* has no price difference, so the test does not apply (v1.4). | `cost.ts estimateSwitch`, `decide` step 6 |
| 6d | **Effort before model** | built into the ladder | Rungs 2 and 3 are the same model, so stepping between them changes effort only. The router still prices that step as a cache miss unless the provider is known to keep the cache across effort changes. | ladder order in the YAML; `whatSwitchLoses`, `estimateSwitch(effortOnly)` |
| 7 | **Sub-tasks** | on, max 3 per task, 15 min each | Self-contained work can be handed to a fresh agent with a written brief. It goes through the same ladder and floors. | `index.ts delegate_subtask` |

Every switch is **priced before it happens**: the estimated cost of the next call if we stay, and if we switch. This uses the current prompt size, whether the cache is still warm, and the provider's prices. The estimate and the provider's reported usage are both written to the decision record.

## Engines (advice only)
Set with `engine:` in the policy file, or with `COPPERLINE_ENGINE`.
- `rules`: hand-written rules on the task text and session signals. No AI model.
- `logistic`: a small statistical model on the same signals. No AI model. Its v0 weights are a hand-set starting point, not trained (see KNOWN_GAPS).
- `jev`: the hosted Jev decision model, if credentials exist. Otherwise it gives no advice and the default rung applies. (It never ran: no credentials.)

## Seeing and stopping it
- `/route`: explains the last few decisions in plain words, with what staying would have cost.
- `/route off`: **turns routing off**. Pi is pinned to `google/gemini-3.5-flash-lite` at medium effort for every call. `/route on` turns it back on. `COPPERLINE_ROUTER=off` does the same at start-up.
- A receipt is printed and saved at the end of each task. It shows the model mix, cost, cache hit rate, and an *estimate* of the cost if pinned to the strong model.

## Changing the policy
1. Edit the YAML and bump `version`.
2. Re-check it against past decision records in `traces/`: every record holds the engine's inputs and the rule that fired.
3. Adopt the change only if held-out runs it was not tuned on support it. The held-out tasks are never used for tuning.

## Version history
| Version | What changed | Why |
|---|---|---|
| 1.0.0 | First policy (Anthropic and OpenAI ladder). Used only for the mock-provider tests. | Interim and design work. |
| 1.1 to 1.3 | Ladder moved to Nemotron and Gemini so the whole evaluation costs $0; reference prices added; policy 1.3.0 is the version of the first held-out Best trial. | Free-tier keys only. |
| **1.4.0** | Exploring before the first edit no longer counts as "no progress"; the payback test no longer applies to a step down between efforts of one model. | In the 1.3.0 held-out traces the router reached the top rung by call 5 or 6 on every task and stayed there (`FAILURES.md` H2, H3). **This change was made after reading held-out traces, not after tuning runs on other tasks, so results for 1.4.0 are an optimistic estimate** (`KNOWN_GAPS.md` G2). |

## Rule → code (every rule has code behind it)
All line numbers are in this repository at policy v1.4.0. `decide()` is `src/policy.ts:89`; it runs inside the virtual model's `route()` (`src/index.ts:104`) **before** Pi sends the request, so every switch is priced and decided before the model changes.

| Rule | Code that applies it |
|---|---|
| Allowed models (the ladder; nothing else can run) | `validatePolicy` `policy.ts:12` (ladder shape, `provider/id`); `route()` can only return `policy.ladder[target]` (`policy.ts:191`) |
| Version number | `validatePolicy` requires `version` (`policy.ts:17`); it is written into every decision record |
| Start rung, `default_rung` | `decide` step 1, `policy.ts:97-100` |
| 1a Step up (4 signals) | `stepUpSignal` `policy.ts:208` (failed commands, failing tests after an edit, same-file edits, turns without progress); signals computed in `extractFeatures` `signals.ts:31`; applied `policy.ts:107-110`, one rung at a time |
| 1b Step down | `stepDownSignal` `policy.ts:217` (tests pass after failing; clean turns); applied `policy.ts:111-113` |
| 1c Follow advice only when the cache is cold | `policy.ts:114-119` (`!pc.currentCacheWarm`) |
| 2 Cost ceiling (80% / 100%) | `decide` step 2, `policy.ts:122-134` |
| 3 Latency target | `decide` step 3, `policy.ts:136-144` |
| 4 Floors for sensitive paths (applied after everything else, including the engine) | `floorsForPath` `policy.ts:52`, `floorRung` `policy.ts:65`, applied `policy.ts:150-158`; sub-tasks inherit them (`index.ts`, `parentSensitive`); unit tests "floors hold…" and "prompt injection…" |
| 5 Clamp to the ladder | `policy.ts:146-148` |
| 6a No flip-flopping | `policy.ts:172-175` (`min_calls_between_switches`) |
| 6b Switch budget | `policy.ts:168-171` (`max_switches_per_task`) |
| 6c Step down to another model only if it pays back | `policy.ts:176-187`, using `estimateSwitch` `cost.ts:68` |
| 6d Effort before model | ladder order in the policy file; priced as a cache miss by `estimateSwitch(effortOnly)` `cost.ts:68`; `whatSwitchLoses` in `index.ts` |
| 7 Sub-tasks (on/off, max per task, start rung, timeout) | `index.ts:411` (`enabled`), `:428` (`max_per_task`), `:442` (`start_rung_if_no_advice`), `:447` (`timeout_seconds`) |
| `/route`, `/route off`, `/route receipt` | `pi.registerCommand("route")` `index.ts:363`; `pinOff` `index.ts:384`; receipts `receipt.ts` |

**An engine's answer can only suggest a rung.** It never sees the policy, and `decide()` clamps the result to `[floor, top]` after every other rule (`policy.ts:150-158`). Words in a task can raise a floor (by naming a sensitive path) but cannot lower one.
