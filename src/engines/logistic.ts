// Engine 2 — a small logistic model on session features. No LLM.
// p = sigmoid(b + Σ w_i·x_i) is the probability the work needs a stronger rung.
// Weights live in weights/*.json. The shipped v0 weights are a hand-set PRIOR, not trained:
// scripts/train-logistic.ts fits them from decision records once tuning runs have outcomes.
import type { Engine, SessionFeatures, Suggestion } from "../types.ts";

export interface LogisticWeights {
  version: string;
  trained: boolean;
  note: string;
  bias: number;
  weights: Record<string, number>;
  thresholds: number[]; // ascending cut points on p, one fewer than rungs
}

export function featureVector(f: SessionFeatures): Record<string, number> {
  return {
    hard_words: Math.min(f.hardWords, 5),
    easy_words: Math.min(f.easyWords, 5),
    log_task_chars: Math.log10(1 + f.taskChars),
    log_prefix_k: Math.log10(1 + f.prefixTokens / 1000),
    failed_total: Math.min(f.failedCommandsTotal, 10),
    failed_in_a_row: Math.min(f.failedCommandsInARow, 5),
    tests_failing: f.testsFailing ? 1 : 0,
    tests_ever_failed: f.testsEverFailed ? 1 : 0,
    files_touched: Math.min(f.filesTouched, 10),
    max_same_file_edits: Math.min(f.maxSameFileEdits, 10),
    turns_without_progress: Math.min(f.turnsWithoutProgress, 10),
    sensitive: f.sensitiveTouched.length > 0 ? 1 : 0,
  };
}

export const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

export function predict(w: LogisticWeights, f: SessionFeatures): number {
  const x = featureVector(f);
  let z = w.bias;
  for (const [k, v] of Object.entries(x)) z += (w.weights[k] ?? 0) * v;
  return sigmoid(z);
}

export function makeLogisticEngine(w: LogisticWeights, top: number): Engine {
  return {
    name: "logistic",
    usesLLM: false,
    async suggest(f: SessionFeatures): Promise<Suggestion> {
      const p = predict(w, f);
      let rung = 0;
      while (rung < w.thresholds.length && p >= w.thresholds[rung]) rung++;
      return {
        rung: Math.min(rung, top),
        confidence: Math.round(Math.abs(p - 0.5) * 2 * 100) / 100,
        rationale: `p(needs stronger)=${p.toFixed(3)} with weights ${w.version}${w.trained ? "" : " (untrained prior)"}`,
      };
    },
  };
}
