// Engine 1 — rules on session features. No LLM.
import type { Engine, SessionFeatures, Suggestion } from "../types.ts";

export function rulesScore(f: SessionFeatures): { score: number; parts: string[] } {
  const parts: string[] = [];
  let s = 0;
  const add = (v: number, why: string) => {
    if (v) {
      s += v;
      parts.push(`${v > 0 ? "+" : ""}${v} ${why}`);
    }
  };
  add(Math.min(f.hardWords, 3), "hard-sounding words in the task");
  add(-Math.min(f.easyWords, 2), "easy-sounding words in the task");
  add(f.taskChars > 4000 ? 1 : f.taskChars < 400 ? -1 : 0, "task length");
  add(f.failedCommandsTotal >= 3 ? 1 : 0, "3+ failed commands so far");
  add(f.testsEverFailed ? 1 : 0, "tests have failed in this task");
  add(f.filesTouched >= 4 ? 1 : 0, "4+ files edited");
  add(f.prefixTokens > 120_000 ? 1 : 0, "very long context");
  return { score: s, parts };
}

export function scoreToRung(score: number, top: number): number {
  const r = score <= -1 ? 0 : score === 0 ? 1 : score <= 2 ? 2 : 3;
  return Math.min(r, top);
}

export function makeRulesEngine(top: number): Engine {
  return {
    name: "rules",
    usesLLM: false,
    async suggest(f: SessionFeatures): Promise<Suggestion> {
      const { score, parts } = rulesScore(f);
      return {
        rung: scoreToRung(score, top),
        confidence: Math.min(0.9, 0.5 + 0.1 * Math.abs(score)),
        rationale: `score ${score}${parts.length ? ": " + parts.join(", ") : " (no features fired)"}`,
      };
    },
  };
}
