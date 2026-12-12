# Memo: model routing for Copperline's coding agents

**To:** VP of Engineering · **From:** Internal Tooling · **Date:** 12 December 2026

**Recommendation: do not turn routing on for engineers. Keep Pi pinned to one model.** The router is built, readable and can be switched off, but on the five held-out tasks it did not do better than a pinned model: 0 of 11 routed runs passed, against 2 of 7 for the pinned dearest model and 2 of 10 for the pinned cheapest. Five tasks is too few to say routing is *worse*, but nothing here supports a saving. To get an answer, tune the router on other tasks, then run one frozen version on a fresh list with stronger models.

**What routing saved and cost on these tasks** (reference cost = reported tokens × published prices; actual spend was $0 on free tiers; details in `RESULTS.md`):

| Configuration | Runs | Passed | Reference cost per run | Cost per passed task |
|---|---|---|---|---|
| A: pinned dearest model (Gemini 3.5 Flash-Lite) | 7 | 2 | $0.20 | $0.72 |
| B: pinned cheapest (Nemotron 3.5 Lightning) | 10 | 2 | $0.03 | $0.17 |
| Best 1.3.0 (first router) | 5 | 0 | $0.28 | no passes |
| Best 1.4.0 (revised router) | 6 | 0 | $0.17 | no passes |

The first router climbed to its most expensive setting by call 5 on every task and stayed there: 35% more per run than the pinned model, no saving. The revised router uses the cheap model for most calls and costs 16% less per run than A, but passed nothing, so there is no cost per passed task. The cheapest pinned model passed as often as the dearest, which says more about how hard these tasks are for small free models than about routing.

**What an engineer will see**
- `/route`: the last decisions in plain words, with what staying on the previous model would have cost and what each switch lost.
- A receipt after every task: which models ran, the cost, the cache hit rate, and an **estimate**, labelled as one, of what staying pinned to the strongest model would have cost.
- A decision record for every call (`traces/`), including the rule that fired.

**How to turn it off:** type `/route off`. Pi then uses Gemini 3.5 Flash-Lite at medium effort for every call, as without the router. `/route on` resumes. Starting Pi with `COPPERLINE_ROUTER=off` does the same.

**What we are not sure of** (`KNOWN_GAPS.md`): five tasks, one or two trials each; the revised router was changed after we read the first one's held-out traces, so its result is optimistic; sub-tasks and sensitive-path floors never ran on a real task; some runs were cut short by provider errors (counted and marked).
