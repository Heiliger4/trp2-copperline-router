// Engine 3 — hosted decision model (Jev via Pi's classifier API). Uses an LLM-based service.
// Returns null when Jev is not configured; the policy then uses its default rung.
// The engine sees only the first user message and a few features; its answer is ADVICE.
import type { Engine, SessionFeatures, Suggestion } from "../types.ts";

export function makeJevEngine(top: number): Engine & { attach(ctx: any, firstUserText: () => string, signal?: AbortSignal): void } {
  let ctxRef: any = null;
  let getText: () => string = () => "";
  let sig: AbortSignal | undefined;
  return {
    name: "jev",
    usesLLM: true,
    attach(ctx, firstUserText, signal) {
      ctxRef = ctx;
      getText = firstUserText;
      sig = signal;
    },
    async suggest(f: SessionFeatures): Promise<Suggestion | null> {
      const reg = ctxRef?.modelRegistry;
      const jev = reg?.findOfType?.("classifier", "typesafe", "jev-latest");
      if (!jev) return null;
      const res = await reg.classify(
        jev,
        {
          state: { prompt: getText().slice(0, 16_000), failed_commands: f.failedCommandsTotal, tests_failing: f.testsFailing },
          questions: {
            tier: {
              type: "choice",
              instructions: "Which model tier does the software engineering work in `prompt` need?",
              criteria: {
                economy: "Mechanical edits, renames, docs, one-line fixes",
                standard: "Ordinary features and bug fixes in one area",
                frontier: "Subtle bugs, cross-cutting changes, hard debugging",
              },
            },
          },
        },
        { signal: sig },
      );
      if (res?.stopReason !== "stop") return null;
      const a = res.answers?.tier;
      if (a?.type !== "choice") return null;
      const p = a.probabilities ?? {};
      const order = ["economy", "standard", "frontier"];
      let best = "standard";
      for (const k of order) if ((p[k] ?? 0) > (p[best] ?? 0)) best = k;
      return { rung: Math.min(order.indexOf(best), top), confidence: p[best] ?? 0.5, rationale: `jev: ${JSON.stringify(p)}` };
    },
  };
}
