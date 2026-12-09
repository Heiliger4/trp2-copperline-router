// Fit the logistic engine's weights from decision records of TUNING runs (never held-out runs).
// Label per task: 1 if the task failed while running mostly below rung 2, or passed only after a step-up;
// 0 if it passed on rung <= 1. Each call-level record contributes its features with its task's label.
//   node scripts/train-logistic.ts runs-tuning weights/logistic-v1.json
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { featureVector, sigmoid } from "../src/engines/logistic.ts";

const [root = "runs-tuning", out = "weights/logistic-v1.json"] = process.argv.slice(2);
if (/(^|\/)runs(\/|$)/.test(root)) throw new Error("Refusing to train on runs/ (held-out). Use runs-tuning/.");
const files: string[] = [];
const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); statSync(p).isDirectory() ? walk(p) : p.endsWith(".decisions.jsonl") && files.push(p); } };
walk(root);
const X: Record<string, number>[] = [];
const Y: number[] = [];
for (const f of files) {
  const recs = readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((r) => r.type === "decision" && r.level === "call");
  const outcome = recs.find((r) => r.task_outcome)?.task_outcome;
  if (!outcome) continue; // run scripts/build-results.ts first: it writes outcomes into the records
  const maxRung = Math.max(...recs.map((r) => r.policy.to.rung));
  const label = outcome.passed ? (maxRung >= 2 ? 1 : 0) : 1;
  for (const r of recs) { X.push(featureVector(r.engine.inputs)); Y.push(label); }
}
if (X.length < 20) { console.error(`Only ${X.length} labelled records: not enough to fit. Keep the prior weights.`); process.exit(1); }
const keys = Object.keys(X[0]);
const w: Record<string, number> = Object.fromEntries(keys.map((k) => [k, 0]));
let b = 0;
for (let epoch = 0; epoch < 2000; epoch++) {
  const g: Record<string, number> = Object.fromEntries(keys.map((k) => [k, 0]));
  let gb = 0;
  X.forEach((x, i) => { const p = sigmoid(b + keys.reduce((s, k) => s + w[k] * x[k], 0)); const e = p - Y[i]; gb += e; for (const k of keys) g[k] += e * x[k]; });
  b -= (0.05 * gb) / X.length;
  for (const k of keys) w[k] -= 0.05 * (g[k] / X.length + 0.01 * w[k]); // L2
}
writeFileSync(out, JSON.stringify({ version: out.replace(/^.*\//, "").replace(".json", ""), trained: true, note: `Fitted on ${X.length} call records from ${files.length} tuning tasks under ${root}`, bias: b, weights: w, thresholds: [0.3, 0.5, 0.8] }, null, 2));
console.log(`wrote ${out} from ${X.length} records`);
