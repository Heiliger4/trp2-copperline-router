# DESIGN — Copperline router (plugin v1.0.0, policy v1.4.0, Pi 1.8.0, Harbor 0.28.0)

## Shape
`src/index.ts` registers a **virtual model `copperline/auto`**. Pi calls its `route()` before **every** LLM request and gets back a physical model and thinking level. Per call: **features** (`signals.ts`, from the conversation Pi is about to send) → **engine** (advice) → **policy** (`policy.ts decide`: the decision, floors applied after the advice) → **switch priced** (`cost.ts`) → **decision record** (JSONL; reported usage attached at `message_end`). The plugin never edits Pi's messages, system prompt or tool list, with one narrow exception (a missing provider-required field, table below).

## Engines and their shared interface
`Engine { name; usesLLM; suggest(features) → { rung, confidence, rationale } | null }`. Engines know rungs, not models, and never see the policy; swapping is one word (`engine:` or `COPPERLINE_ENGINE`). **rules** and **logistic** use no LLM (a score from session features; σ(b + w·x) with hand-set weights); **jev** is a hosted classifier that never ran (no credentials). Only `rules` ran on real tasks.

## Levels of routing, and what each receives
| Level | When | Context the work receives | Cost |
|---|---|---|---|
| 1. Between LLM calls | every `route()` | Pi's own full context, unchanged | stay: cache read; switch: the whole prefix written again on the new model |
| 2. Sub-task | `delegate_subtask` tool | **only a written spec** (`subtask.ts renderSpec`): goal, known facts, files, constraints, acceptance check; a separate `pi --no-extensions --no-session` process | a cold cache by construction (spec + Pi's system prompt and tools, about 3k tokens) |

The child has no history, so everything the parent knew that the work needs must be in the spec (`known_facts`, `files`, `constraints`), and it needs an `acceptance` check to know when to stop. A sub-task is the one place the plugin assembles context, and it is also the cheapest moment to pick a cheaper model, because the cache is cold anyway.

Sub-tasks inherit the parent's triggered floors (a bug we found and fixed, FAILURES F2). Level 2 was never used on a real run (KNOWN_GAPS G6).

## Switch-cost model (`cost.ts`)
For the next call with prompt P on model m: **warm** = time since m's last call < its cache lifetime (default 300 s) **and** no compaction since. Then C = warm ? min(cached prefix of m, P) : 0 and U = P − C, and `cost = C·cacheRead + U·write + O·output`; *write* is the cache-write price where the provider has one; Gemini and NVIDIA bill cache writes at the input price (implicit caching), so for these two models the write premium is 0. O = median of recent output sizes. The cached prefix per model comes from **reported** usage. A step down to another model must pay back: `payback = (switch_now − stay_now) / (stay_per_call − target_per_call) ≤ 5 calls`; a step down between efforts of the same model has no price difference, so it skips the test (v1.4). **When does a switch pay?** At 60k warm tokens, switching to a model at 1/5 of the price makes the next call 5× dearer (read 0.05×, write 1.25×; unit test), so rule 1c follows the engine only when the cache is already cold: after an idle gap, a compaction, or at a sub-task start. Prices are the published **reference prices** (`reference_prices` in the policy): both models run on free tiers and Pi lists the NVIDIA ones at $0.

**Check on real runs** (`scripts/trace-facts.py`): switch-call estimates differ from the cost computed from reported tokens by a median of 5% (n = 31); across all calls 32%, mostly the output-size guess; warm vs cold right on 871 of 963 calls. Mock provider earlier: 0.2%, n = 9.

## What each switch loses (the `loses` field on every switch record)
- **Model change**: the warm cache (about P tokens, written again); other models' **thinking blocks**, because Pi does not replay them; on a **provider change**, provider-specific tool-call ids and reasoning signatures.
- **Effort change, same model**: priced as a cache miss unless the model keeps the cache across effort changes (OpenAI Responses). Pi's catalogue sets that flag on Anthropic models too, where Anthropic says it invalidates the cache; we price a miss. Unverified for Gemini (KNOWN_GAPS G13).
- **Gemini and foreign history**: Gemini rejects a conversation whose function calls came from another model (HTTP 400, missing thought signature). After a switch into Gemini, `gemini.ts` adds Google's documented placeholder signature to those calls. Nothing else in the request changes.

## Every place the plugin touches an outgoing request
| Where | What it changes | Messages, system prompt or tool list? |
|---|---|---|
| `route()` (`index.ts`) | only the model and effort Pi uses for the call | no |
| `throttle.ts` (`before_provider_request`) | waits before a Google request is sent | no (no byte changes) |
| `gemini.ts` (`before_provider_request`) | adds a placeholder `thoughtSignature` to function-call parts in the history that have none, only on requests to a Google model. Without it Gemini answers HTTP 400 after a switch from another model. It fired 286 times, always logged as `gemini_signature_patch`; a unit test asserts the request is otherwise byte-identical. | **adds one metadata field to history parts; no message text, system prompt or tool list changes** |
| `delegate_subtask` (`index.ts`, `subtask.ts`) | builds the written spec for a child process | sub-tasks only |
| `delegate_subtask` registration | adds one tool to Best's tool list (about 150 tokens; confound G6) | yes: a tool is added, in Best only |

## Compaction
Compaction rewrites the head of the prompt, so it is a **cache reset for every model**. On `session_compact` the router clears its cache map and writes a `cache_reset` record. **Observed in Pi 1.8.0:** Pi can compact *after* `route()` returned, so the reset belongs to the call already in flight; that record is marked `compaction_after_route` and its estimate says it is stale. Compaction also erases signal history, so a step down can be missed (F4, open). 

## Does a model change take effect at the next LLM call? Yes, tested two ways
1. `pi.setModel()` during a run (`test/e2e/setmodel-probe.ts`): called at 15:49:10.969; the next request reached the mock provider at 10.979 on the new model.
2. Virtual-model routing: in every real held-out Best decision, the model chosen is the model the provider received (`routed_model_matches: true`, 963 of 963).

## Platform
Pi `@earendil-works/pi-coding-agent@1.8.0` (`docker/Dockerfile.pi`); Harbor 0.28.0 with adapter `copperline_harbor.copperline_pi:CopperlinePi` (a subclass of Harbor's `pi` agent that uploads the plugin and adds `--extension`); configurations A and B use `PlainPi`, the same subclass without the plugin (it loads only the rate limiter). Keys are read from the host environment at exec time, never passed with `--ae` (Harbor writes those into its config files).
