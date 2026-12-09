// Test-only: trigger a real Pi compaction mid-run (after the Nth tool result) through ctx.compact(),
// so the router's compaction handling can be observed. Threshold compaction is not used because it
// did not fire in print mode in our runs (see KNOWN_GAPS.md).
import { appendFileSync } from "node:fs";
export default function (pi: any) {
  let n = 0;
  let fired = false;
  const after = Number(process.env.FORCE_COMPACT_AFTER ?? 4);
  pi.on("turn_end", async (_e: any, ctx: any) => {
    n++;
    if (fired || n < after) return;
    fired = true;
    ctx.compact({
      customInstructions: "Keep: the bug, the failing test, the fix.",
      onComplete: () => appendFileSync("/out/force-compact.jsonl", JSON.stringify({ at: new Date().toISOString(), event: "compaction complete", after_turn: n }) + "\n"),
      onError: (e: any) => appendFileSync("/out/force-compact.jsonl", JSON.stringify({ at: new Date().toISOString(), event: "compaction error", error: String(e?.message ?? e) }) + "\n"),
    });
  });
}
