# DESIGN — Copperline router (plugin v1.0.0, Pi 1.8.0, Harbor 0.28.0)

## Shape
`src/index.ts` registers a **virtual model `copperline/auto`**. Pi calls its `route()` before **every** LLM request, and it returns a physical model and thinking level. Per call, the pipeline is: **features** (`signals.ts`, from the conversation Pi is about to send) → **engine** (advice) → **policy** (`policy.ts decide`: the decision, with floors applied after the advice) → **switch priced** (`cost.ts`) → **decision record** (JSONL; usage attached at `message_end`). The plugin never rewrites a provider request, never edits Pi's context, and doesn't use `before_provider_request`. It chooses the model, and Pi assembles everything else.

## Engines and their shared interface
`Engine { name; usesLLM; suggest(features) → { rung, confidence, rationale } | null }` (`types.ts`). Engines know rungs, not models, and never see the policy. Swapping means changing one word (`engine:` or `COPPERLINE_ENGINE`); `decide()` is identical for all of them.
- **rules** (no LLM): a score from task words, length, failures, failing tests, files touched and context size, mapped to a rung.
- **logistic** (no LLM): p = σ(b + w·x) over 12 session features. The v0 weights are a hand-set prior; `scripts/train-logistic.ts` refits them on tuning traces only.
- **jev** (hosted): Pi's classifier API (`typesafe/jev-latest`) on the first user message. Returns `null` when Jev isn't configured, and we have no Jev credentials.

## Levels of routing, and what each receives
| Level | When it decides | Context the work receives | What it costs |
|---|---|---|---|
| 1. Between LLM calls | every `route()` (reason user / continuation / retry) | Pi's own full context, unchanged | staying: cache read of the prefix; switching: the whole prefix re-written on the new model (see below) |
| 2. Sub-task | `delegate_subtask` tool | **only a written spec**: goal, known facts, files, constraints, acceptance check (`subtask.ts renderSpec`). The child is a separate `pi --no-extensions --no-session` process. | a cold cache by construction: spec plus Pi's system prompt and tools (~3k tokens) written once; no parent history |
| (direct) | compaction summaries | Pi's summary request | current rung; logged as `direct_request`, not a decision |
Sub-tasks inherit the parent's triggered floors, so delegating can't escape a floor (we observed that bug before fixing it; FAILURES F2).

## Switch-cost model (`cost.ts`)
For the next call with prompt P tokens on model m: **warm** = time since m's last call < m's cache lifetime (Pi catalogue `promptCache.short`, default 300 s) **and** no compaction since. Then C = warm ? min(cached prefix of m, P) : 0 and U = P − C, and
`cost = C·cacheRead + U·write + O·output`, where *write* = the cache-write price if the API bills writes (Anthropic Messages), else the input price (OpenAI-style completions report no writes; observed). O = the median of recent output sizes. The cached prefix per model comes from **reported** usage (input + cacheRead + cacheWrite of its last call). So switching *back* to a model used within its cache lifetime is priced as a partial hit (observed: 1,600 cached tokens reported at e2e step-down). Step-downs must pay back: `payback = (switch_now − stay_now) / (stay_per_call − target_per_call)` ≤ 5 calls. **When does a switch pay?** At 60k warm tokens, Sonnet 5.5 (read 0.05×, write 1.25×) to a model at 1/5 of its price: the next call costs 5× more (0.006 vs 0.03 USD; unit test). The switch is free or cheaper whenever the cache is already cold: after an idle gap past the TTL, after compaction, or at a sub-task start. Policy rule 1c only follows engine advice at those moments.
**Check:** over 40 e2e calls, switch-call estimates matched the reported cost within 0.2% (median 0.1%, n=9). Warm/cold was predicted right on 33/33 calls, excluding the first call and calls hit by a compaction after routing. Non-switch calls err by a median of 5% because of the output-size guess (`evidence/e2e/*`). These were measured against the mock provider; real-provider drift is unmeasured (KNOWN_GAPS G1).

## What each switch loses (logged in `loses` on every switching record)
- **Model change**: the warm prompt cache (≈P tokens), which the new model writes again; **thinking blocks** of earlier responses from other models, because Pi doesn't replay another model's thinking; and on a **provider change**, provider-specific tool-call ids and reasoning signatures, since Pi re-serialises the history (Pi docs: message-types, virtual-models).
- **Effort change on the same model**: priced as a cache miss, except on the OpenAI Responses APIs when the model declares `compat.supportsMidConvoEffort`. Pi sends effort changes there as `configuration_update` items, which keep the cache (Pi docs, models-configuration). Pi's catalogue also sets the flag on Anthropic models, where Pi's docs say it isn't used and Anthropic says changing thinking parameters invalidates message cache breakpoints (Prompt caching prices A). So for Sonnet's rung 2→3 step we price a miss. The mock imitates this (`EFFORT_BREAKS_CACHE=1`). Unverified on real providers (G2).

## Compaction
Compaction rewrites the head of the prompt, so it's a **cache reset for every model**. On `session_compact` the router clears its cache map and writes a `cache_reset` record. **Observed in Pi 1.8.0:** Pi can compact *after* `route()` returned, because it checks the routed model's window before sending. The reset then belongs to the call already in flight: that record gets `compaction_after_route` (its estimate is stale and says so), and the next call is correctly priced warm. Before the fix, the router priced the next call cold when it was actually warm (F3). Compaction also erases signal history (tests that failed earlier are summarised away), so a step-down can be missed (F4, open). Pi's compaction itself is left alone. We never cancel or customise it.

## Does a model change take effect at the next LLM call? Yes, tested two ways
1. `pi.setModel()` during a run (`test/e2e/setmodel-probe.ts`): called in a `tool_result` handler at 15:49:10.969, and the next request reached the mock provider at 10.979 on the new model (`evidence/e2e/setmodel-probe/`).
2. Virtual-model routing: in every e2e and Harbor run, each decision's model equals the model in the provider's request log (`routed_model_matches: true` on 48/48 routed calls in `evidence/e2e` and `evidence/harbor-smoke`; sub-task children checked in the mock log).

## Platform
Pi `@earendil-works/pi-coding-agent@1.8.0` (`docker/Dockerfile.pi`). Harbor 0.28.0, with agent adapter `copperline_harbor.copperline_pi:CopperlinePi`, a subclass of Harbor's own `pi` agent that uploads the plugin and adds `--extension`. A Harbor run with the plugin loaded is in `evidence/harbor-smoke/`: a `plugin_loaded` record with `pi_version 1.8.0`, `cwd /app`, 9 routed decisions, and reward 1.
