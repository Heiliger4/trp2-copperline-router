// Probe: does pi.setModel() called DURING an agent run take effect at the next LLM call?
// After the first tool result of the run, switch from the CLI-selected model to mock/strong
// and record the time. The mock provider's request log shows which model the next request used.
import { appendFileSync } from "node:fs";
export default function (pi: any) {
  let done = false;
  pi.on("tool_result", async (_e: any, ctx: any) => {
    if (done) return;
    done = true;
    const m = ctx.modelRegistry.find("mock", "strong");
    const ok = await pi.setModel(m);
    appendFileSync("/out/setmodel-probe.jsonl", JSON.stringify({ at: new Date().toISOString(), event: "setModel(mock/strong) during tool_result", ok, ctx_model_after: `${ctx.model?.provider}/${ctx.model?.id}` }) + "\n");
  });
}
