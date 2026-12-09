// Brier score of PREDICTIONS.md against FAILURES.md (Brier 1950): mean over scenarios of (p - o)^2,
// o = 1 if FAILURES.md matches at least one observed failure to the scenario, else 0.
//   node scripts/brier.ts [PREDICTIONS.md] [FAILURES.md]
import { readFileSync } from "node:fs";
const pred = readFileSync(process.argv[2] ?? "PREDICTIONS.md", "utf8");
const failAll = readFileSync(process.argv[3] ?? "FAILURES.md", "utf8");
// Only the "Failures in held-out runs" section is scored (the predictions are about those runs).
const start = failAll.search(/^## Failures in held-out runs/m);
const rest = start < 0 ? "" : failAll.slice(start + 3);
const end = rest.search(/^## /m);
const fail = end < 0 ? rest : rest.slice(0, end);
// prediction rows: | S1 | name | 0.60 | ...
const rows = [...pred.matchAll(/^\|\s*(S\d+)\s*\|[^|]*\|\s*\**(0(?:\.\d+)?|1(?:\.0+)?)\**\s*\|/gm)].map((m) => ({ id: m[1], p: Number(m[2]) }));
// a failure matched to a scenario is written "Scenario: S2" (case-insensitive) in FAILURES.md
const happened = new Set([...fail.matchAll(/scenario:\s*(S\d+)/gi)].map((m) => m[1].toUpperCase()));
let sum = 0;
for (const r of rows) {
  const o = happened.has(r.id) ? 1 : 0;
  sum += (r.p - o) ** 2;
  console.log(`${r.id}  p=${r.p.toFixed(2)}  happened=${o}  (p-o)^2=${((r.p - o) ** 2).toFixed(4)}`);
}
console.log(rows.length ? `Brier score = ${(sum / rows.length).toFixed(4)} over ${rows.length} scenarios (0 is perfect; always saying 0.5 scores 0.25)` : "no predictions parsed");
