// A noisy lint step: prints a long report (like real linters do) and fails.
for (let i = 1; i <= 600; i++) console.log(`calc.js:${i % 40 + 1}:${i % 17 + 1}  warning  Unexpected floating-point comparison in rounding helper (no-float-eq) [rule ${i}]`);
console.error("check failed: 600 warnings, lint config missing"); process.exit(1);
