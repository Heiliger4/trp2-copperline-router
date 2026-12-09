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
- **Built and tested:** the plugin, the policy, 3 engines, 2 routing levels, switch pricing, traces, receipts, `/route` and `/route off`. Tested with 19 unit tests, 5 end-to-end runs of real Pi 1.8.0 in Docker against a scripted mock provider, a `pi.setModel` probe, and one **Harbor** run with the plugin loaded. Everything is in [`evidence/`](evidence/).
- **Not done yet (needs inputs this machine doesn't have):** the A / B / Best runs on the shared held-out SWE-rebench ids. `HELDOUT.md` has not been shared yet, and no provider API keys were available. **So `RESULTS.md` has no results.** Nothing in this repository is a measured saving on real tasks. See [KNOWN_GAPS.md](KNOWN_GAPS.md).

## Install (one command)
Run inside the container or VM where Pi runs, never where your own credentials sit:
```bash
scripts/install.sh        # installs Pi 1.8.0 if missing, then `pi install <this repo>`
pi --model copperline/auto
```
Quick test without installing: `pi -e ./src/index.ts --model copperline/auto`.

## Run a configuration through Harbor (one command)
```bash
# keys in ~/.trp-keys.env (chmod 600): ANTHROPIC_API_KEY=…  OPENAI_API_KEY=…
scripts/run-config.sh A    HELDOUT.md     # Pi pinned to anthropic/claude-sonnet-5-5 (strongest in pool)
scripts/run-config.sh B    HELDOUT.md     # Pi pinned to anthropic/claude-haiku-5-5 (cheapest; 20× cheaper input)
scripts/run-config.sh Best HELDOUT.md     # Pi + this plugin (engine from the policy; or add: rules | logistic | jev)
node scripts/build-results.ts             # writes RESULTS.md and traces/ from runs/ only
node scripts/brier.ts                     # Brier score of PREDICTIONS.md against FAILURES.md
```
The dataset defaults to `ibragim-badertdinov/swe-rebench-07-2026` (`DATASET=` to override). Ids in a file other than `HELDOUT.md` go to `runs-tuning/`, never to `runs/`. Keys are **never** passed with `--ae`: Harbor writes `--ae` values into `config.json` and `result.json` in plain text (we checked). The Best adapter injects them at exec time instead, and `scripts/check-no-secrets.sh` scans every run.

## Using it
- `/route`: the last decisions in plain words, what staying would have cost, and what each switch lost.
- `/route off`: routing off; Pi is pinned to `anthropic/claude-sonnet-5-5` (medium). `/route on` resumes. `COPPERLINE_ROUTER=off` does the same at start-up.
- `/route receipt`: the end-of-task receipt (model mix, cost, cache hit rate, and an **estimated** pinned-to-A cost).
- Decision records: `<session dir>/../copperline/<task>.decisions.jsonl` (in Harbor: `<trial>/agent/pi/copperline/`).

## Tests
```bash
npm ci && npm test                                # 19 unit tests (cost model, floors, injection, signals, receipts)
test/e2e/run-e2e.sh /tmp/out                      # real Pi 1.8.0 in Docker + plugin + mock provider (no keys)
test/e2e/run-setmodel-probe.sh /tmp/probe         # does pi.setModel() mid-run hit the next call? (yes)
```

## Repository map
`src/` plugin · `policy/` the policy file · `weights/` logistic weights · `scripts/` run, results, Brier, training · `copperline_harbor/` Harbor adapter · `harbor/tasks/copperline-smoke` local smoke task · `test/` unit and e2e · `evidence/` e2e and Harbor smoke outputs · `interim/` Sim Hours world and scenarios · `runs/`, `traces/` held-out outputs (empty until run).

## Credits and what is ours
- **Pi** (MIT, earendil-works): the virtual-model API and the `examples/extensions/jev-router.ts` pattern (route by phase, keep router state) informed `src/index.ts`. **No code was copied.** The Jev engine (`src/engines/jev.ts`) uses the same `ctx.modelRegistry.classify()` call shape as that example, with our own question and mapping. The `subagent` example informed the child-process approach (`pi --mode json -p --no-session`); `src/subtask.ts` is our own, smaller version.
- **pi-jev-router 0.5.0** (MIT): read for comparison, not forked.
- **Harbor** (`harbor.agents.installed.pi.Pi`): subclassed, not modified.
- **`yaml` 2.9.0** (ISC, eemeli/yaml, no dependencies): the only runtime dependency. Reviewed before install.
- **Ours:** everything under `src/`, `policy/`, `weights/`, `scripts/`, `copperline_harbor/`, `test/` and `harbor/tasks/`. Written with an AI coding agent (Claude Code), reviewed and tested as described above. Every claim in this repository is the submitter's to check and defend (see [CLAIMS.md](CLAIMS.md)).
