# Memo — model routing for Copperline's coding agents

**To:** VP of Engineering · **From:** Internal Tooling · **Date:** 7 December 2026

**Recommendation: don't turn routing on for engineers yet.** The router is built, readable and can be switched off, but **we haven't yet measured what it saves or costs on real tasks**. Run the three-way comparison below on the held-out task list first. If it shows lower cost per *passed* task than pinned Sonnet, with no more failed tasks, then pilot it behind `/route on` for one team. If it doesn't, the honest answer is that routing doesn't pay for us, and we keep one pinned model.

**What it saved and cost on these tasks:** not measured. The held-out list hasn't arrived and the provider keys weren't available, so `RESULTS.md` is empty. Everything we *have* measured used a scripted test model, not a real one. It shows the plumbing works (every routing decision reached the model it chose), and that the router's price estimates matched the reported cost within 0.2% whenever it switched. It says nothing about quality. Published studies warn that routers often add nothing (Scrouting 2026) and that cheap-looking savings can hide failed tasks (TwinRouterBench 2026).

**How it decides, in one line:** start on a mid-priced model; move up after real trouble (failed commands, failing tests, the same file edited again and again); move down after recovery, but only if the cheaper model earns back the cost of rebuilding the prompt cache within 5 calls. Payments and auth code never drops below the strong model, whatever the ticket says. All rules are in one file, explained in `POLICY.md`.

**What an engineer will see:**
- A short status when the model changes.
- `/route`: the last decisions in plain words, with what staying would have cost.
- A receipt after every task: which models ran, the cost, the cache hit rate, and an estimate of the cost on pinned Sonnet.

**How to turn it off:** type `/route off`. Pi then uses Claude Sonnet 5.5 for every call, as today. Or start Pi with `COPPERLINE_ROUTER=off`.

**Risks we already know** (details in `KNOWN_GAPS.md`):
- Ticket wording can make it start too cheap on ordinary code. It recovers after failures, but that wastes calls.
- Its quality rules are hand-set and haven't been tuned on our work.
- Harbor's own cost figures leave out sub-task costs, so dashboards must use our receipts.
