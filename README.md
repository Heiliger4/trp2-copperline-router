# Copperline router — a model router for the Pi coding agent (TRP2 Week 1)

A Pi plugin that decides, call by call and sub-task by sub-task, which model and how much reasoning effort handle the next piece of work. It prices every switch against the warm prompt cache before making it, keeps a readable policy separate from swappable decision engines, explains itself (`/route`, receipts), and switches off with one command (`/route off`).

| | |
|---|---|
| Pi | `@earendil-works/pi-coding-agent@1.8.0` (pinned; `docker/Dockerfile.pi`) |
| Harbor | `0.28.0` |
| Agent adapter | `copperline_harbor.copperline_pi:CopperlinePi` (subclass of Harbor's `pi` agent) |
| Policy | [`policy/copperline-policy.yaml`](policy/copperline-policy.yaml), explained in [POLICY.md](POLICY.md) |
| Design | [DESIGN.md](DESIGN.md) |

## Status — read this first
- **Built and tested:** the plugin, the policy (v1.4.0), 3 engines, 2 routing levels, switch pricing, traces, receipts, `/route` and `/route off`. 24 unit tests; end-to-end runs of real Pi 1.8.0 in Docker against a mock provider; a `pi.setModel` probe; and **real held-out runs**: A, B and Best on the five shared SWE-rebench tasks through Harbor 0.28.0 (`runs/`, `traces/`, `RESULTS.md`).
- **What the results say:** very little. Five tasks, one or two trials, pass counts of 0 to 1 per trial. **No claim that routing is better or worse is supported** (`KNOWN_GAPS.md` G0). Best's first policy (1.3.0) locked onto its top rung; the revised 1.4.0 uses the cheap model for most calls but was changed after reading held-out traces (G2).
- **Free tiers only, actual spend $0.** A = Gemini 3.5 Flash-Lite (Google), B = Nemotron 3.5 Lightning (NVIDIA); price gaps 6× on input and 15.6× on output at published prices checked 12 Dec 2026. Reported cost is reference cost (tokens × published price), never money spent.

## Install (one command)
Run inside the container or VM where Pi runs, never where your own credentials sit:
```bash
scripts/install.sh        # installs Pi 1.8.0 if missing, then `pi install <this repo>`
pi --model copperline/auto
```
Quick test without installing: `pi -e ./src/index.ts --model copperline/auto`.

## Run a configuration through Harbor (one command)
```bash
# keys in ~/.trp-keys.env (chmod 600): GEMINI_API_KEY=…  NVIDIA_API_KEY=…  (free tiers, actual spend $0)
scripts/run-config.sh A    HELDOUT.md     # Pi pinned to google/gemini-3.5-flash-lite (the dearest model in the pool)
scripts/run-config.sh B    HELDOUT.md     # Pi pinned to nvidia/nemotron-3.5-lightning-30b-a3b (the cheapest model in the pool)
scripts/run-config.sh Best HELDOUT.md     # Pi + this plugin (engine from the policy; or add: rules | logistic | jev)
node scripts/build-results.ts             # writes RESULTS.md and traces/ from runs/ only
node scripts/brier.ts                     # Brier score of PREDICTIONS.md against FAILURES.md
```
Each task id in `HELDOUT.md` runs as its own Harbor job from the registry task `swe-rebench/<id>` (the ids as the program team shared them). Ids in a file whose name lacks `HELDOUT` go to `runs-tuning/`, never to `runs/`. Some trials were run from partial copies of the list (a file name containing `HELDOUT`) when only some tasks needed a rerun; every run found under `runs/` is counted. Keys are **never** passed with `--ae`: Harbor writes `--ae` values into `config.json` and `result.json` in plain text (we checked). The Best adapter injects them at exec time instead, and `scripts/check-no-secrets.sh` scans every run.

## Using it
- `/route`: the last decisions in plain words, what staying would have cost, and what each switch lost.
- `/route off`: routing off; Pi is pinned to `google/gemini-3.5-flash-lite` (medium). `/route on` resumes. `COPPERLINE_ROUTER=off` does the same at start-up.
- `/route receipt`: the end-of-task receipt (model mix, cost, cache hit rate, and an **estimated** pinned-to-A cost).
- Decision records: `<session dir>/../copperline/<task>.decisions.jsonl` (in Harbor: `<trial>/agent/pi/copperline/`).

## Tests
```bash
npm ci && npm test                                # 19 unit tests (cost model, floors, injection, signals, receipts)
test/e2e/run-e2e.sh /tmp/out                      # real Pi 1.8.0 in Docker + plugin + mock provider (no keys)
test/e2e/run-setmodel-probe.sh /tmp/probe         # does pi.setModel() mid-run hit the next call? (yes)
```

## Repository map
`src/` plugin (`throttle.ts` rate limiter, `gemini.ts` signature placeholder) · `policy/` the policy file · `weights/` logistic weights · `scripts/` run, results, Brier, `classify-runs.py`, `trace-facts.py`, `reference-prices.json` · `copperline_harbor/` Harbor adapters (`CopperlinePi`, `PlainPi`) · `harbor/tasks/copperline-smoke` local smoke task · `test/` unit and e2e · `evidence/` mock-provider e2e and Harbor smoke outputs · `interim/` Sim Hours world and scenarios · `runs/`, `traces/` held-out outputs · `runs-infra-errors/`, `runs-invalid-quota/`, `runs-interrupted/` attempts that never produced a measurement (not in RESULTS.md; see KNOWN_GAPS G16).

## Credits and what is ours
- **Pi** (MIT, earendil-works): the virtual-model API and the `examples/extensions/jev-router.ts` pattern (route by phase, keep router state) informed `src/index.ts`. **No code was copied.** The Jev engine (`src/engines/jev.ts`) uses the same `ctx.modelRegistry.classify()` call shape as that example, with our own question and mapping. The `subagent` example informed the child-process approach (`pi --mode json -p --no-session`); `src/subtask.ts` is our own, smaller version.
- **pi-jev-router 0.5.0** (MIT): read for comparison, not forked.
- **Harbor** (`harbor.agents.installed.pi.Pi`): subclassed, not modified. Our two subclasses (`CopperlinePi` for Best, `PlainPi` for A and B in `copperline_harbor/copperline_pi.py`) only add run-time key injection, longer Pi retries and the rate limiter; `PlainPi` loads no router.
- **Google's Gemini API documentation** (thought signatures): the placeholder signature value used in `src/gemini.ts` is the one Google documents for history transferred from another model.
- **`yaml` 2.9.0** (ISC, eemeli/yaml, no dependencies): the only runtime dependency. Reviewed before install.
- **Ours:** everything under `src/`, `policy/`, `weights/`, `scripts/`, `copperline_harbor/`, `test/` and `harbor/tasks/`. Written with an AI coding agent (Claude Code), reviewed and tested as described above. Every claim in this repository is the submitter's to check and defend (see [CLAIMS.md](CLAIMS.md)).
