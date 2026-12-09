// Engine registry. Every engine implements the same interface (types.ts: Engine).
// Swapping engines is one word in the policy file (`engine:`) or COPPERLINE_ENGINE; the policy code never changes.
import { readFileSync } from "node:fs";
import type { Engine } from "../types.ts";
import { makeJevEngine } from "./jev.ts";
import { type LogisticWeights, makeLogisticEngine } from "./logistic.ts";
import { makeRulesEngine } from "./rules.ts";

export function loadWeights(path: string): LogisticWeights {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function makeEngine(name: string, top: number, weightsPath: string): Engine {
  switch (name) {
    case "rules":
      return makeRulesEngine(top);
    case "logistic":
      return makeLogisticEngine(loadWeights(weightsPath), top);
    case "jev":
      return makeJevEngine(top);
    default:
      throw new Error(`Unknown engine "${name}" (expected rules | logistic | jev)`);
  }
}
