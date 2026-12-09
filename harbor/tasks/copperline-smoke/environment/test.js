const { round2 } = require("./calc.js");
const cases = [[1.005, 1.01], [2.5, 2.5], [0.1 + 0.2, 0.3]];
const failed = cases.filter(([i, o]) => round2(i) !== o);
if (failed.length) { console.log(`${failed.length} failed, ${cases.length - failed.length} passed`); process.exit(1); }
console.log(`${cases.length} passed`);
