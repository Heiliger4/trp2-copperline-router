# Copperline routing policy — v1.0.0

**The rules live in one file:** [`policy/copperline-policy.yaml`](policy/copperline-policy.yaml). This page explains them in plain words. A change to that file is a policy change: give it a new `version`, and check it against past decision records before using it (see "Changing the policy" below).

## What the router does
Before each call to an AI model, the router picks **which model** and **how hard it should think** ("effort"). An *engine* gives advice, and then this *policy* decides. The engine's answer is only ever advice: every rule below is applied after it, in the order shown.

## The ladder (allowed models)
Work moves up and down a ladder one rung at a time. Rung 0 is the cheapest.

| Rung | Name | Model | Effort | Price per million input tokens* |
|---|---|---|---|---|
| 0 | economy | anthropic/claude-haiku-5-5 | low | $0.10 |
| 1 | standard | openai/gpt-6.1-terra | medium | $1.00 |
| 2 | frontier | anthropic/claude-sonnet-5-5 | medium | $2.00 |
| 3 | frontier-deep | anthropic/claude-sonnet-5-5 | high | $2.00 (more thinking) |

\*Prices are read live from Pi's price catalogue, never written in the policy. These are Pi 1.8.0's figures, checked 7 Dec 2026.
No model outside the ladder can ever be used. A task with no advice starts on **rung 1**.

## Rules, in the order they are applied
| # | Rule | Setting | What it means | Code |
|---|---|---|---|---|
| 1a | **Step up** | 2 failed commands in a row · tests fail after an edit · same file edited 3 times · 4 turns without progress | The session is struggling: go up one rung. | `policy.ts stepUpSignal` |
| 1b | **Step down** | tests pass after failing · 6 clean turns in a row | The session has recovered: go down one rung, *if* rule 6c allows it. | `policy.ts stepDownSignal` |
| 1c | **Follow advice only when it's free** | — | Advice to change rung is followed only when the prompt cache is already cold (after an idle gap, a compaction, or at the start). | `policy.ts decide` ("engine_advice_at_cold_cache") |
| 2 | **Cost ceiling** | $3.00 per task | At 80% of the ceiling: no more stepping up. At 100%: go to the cheapest rung the floors allow. | `decide` step 2 |
| 3 | **Latency target** | 45 s median per call | If calls are already slower than this, don't raise effort on the same model. | `decide` step 3 |
| 4 | **Floors for sensitive work** | `payments/`, `billing/`, `ledger/` → rung 2+; `auth/`, `security/`, `crypto/`, secrets → rung 2+; `migrations/`, `.sql` → rung 1+ | As soon as the task reads, edits or **names** such a path, work can't go below that rung. This includes sub-tasks the session hands off. Nothing in a ticket can lower a floor. | `decide` step 5, `floorsForPath`; sub-task inheritance in `index.ts` |
| 5 | **Clamp** | — | Never above the top rung or below rung 0. | `decide` step 4 |
| 6a | **No flip-flopping** | at least 3 calls between switches | A second switch must wait. Floors override this. | `decide` step 6 |
| 6b | **Switch budget** | at most 4 switches per task | — | `decide` step 6 |
| 6c | **Step down only if it pays back** | within 5 calls | A cheaper model must rebuild the prompt cache. It's only worth it if the saving per call earns that back within 5 calls. The calculation is logged. | `cost.ts estimateSwitch`, `decide` step 6 |
| 6d | **Effort before model** | built into the ladder | Rungs 2 and 3 are the same model, so stepping between them changes effort only. The router still prices that step as a cache miss unless the provider is known to keep the cache across effort changes. | ladder order in the YAML; `whatSwitchLoses`, `estimateSwitch(effortOnly)` |
| 7 | **Sub-tasks** | on, max 3 per task, 15 min each | Self-contained work can be handed to a fresh agent with a written brief. It goes through the same ladder and floors. | `index.ts delegate_subtask` |

Every switch is **priced before it happens**: the estimated cost of the next call if we stay, and if we switch. This uses the current prompt size, whether the cache is still warm, and the provider's prices. The estimate and the provider's reported usage are both written to the decision record.

## Engines (advice only)
Set with `engine:` in the policy file, or with `COPPERLINE_ENGINE`.
- `rules`: hand-written rules on the task text and session signals. No AI model.
- `logistic`: a small statistical model on the same signals. No AI model. Its v0 weights are a hand-set starting point, not trained (see KNOWN_GAPS).
- `jev`: the hosted Jev decision model, if credentials exist. Otherwise it gives no advice and rule 1/default applies.

## Seeing and stopping it
- `/route`: explains the last few decisions in plain words, with what staying would have cost.
- `/route off`: **turns routing off**. Pi is pinned to `anthropic/claude-sonnet-5-5` at medium effort for every call. `/route on` turns it back on. `COPPERLINE_ROUTER=off` does the same at start-up.
- A receipt is printed and saved at the end of each task. It shows the model mix, cost, cache hit rate, and an *estimate* of the cost if pinned to the strong model.

## Changing the policy
1. Edit the YAML and bump `version`.
2. Re-check it against past decision records in `traces/`: every record holds the engine's inputs and the rule that fired.
3. Adopt the change only if held-out runs it was not tuned on support it. The held-out tasks are never used for tuning.
