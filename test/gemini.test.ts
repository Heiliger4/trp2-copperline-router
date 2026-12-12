import { test } from "node:test";
import assert from "node:assert/strict";
import { patchGeminiPayload, SKIP_SIGNATURE } from "../src/gemini.ts";

test("gemini: foreign function calls get the placeholder signature, own signatures and other parts are untouched", () => {
  const payload = { contents: [
    { role: "user", parts: [{ text: "hi" }] },
    { role: "model", parts: [{ functionCall: { name: "bash", args: {} } }, { functionCall: { name: "read", args: {} }, thoughtSignature: "real" }, { text: "x" }] },
  ] };
  const { patched } = patchGeminiPayload(payload);
  assert.equal(patched, 1);
  assert.equal((payload.contents[1].parts[0] as any).thoughtSignature, SKIP_SIGNATURE);
  assert.equal((payload.contents[1].parts[1] as any).thoughtSignature, "real");
  assert.deepEqual(payload.contents[0].parts, [{ text: "hi" }]);
});
test("gemini: payloads without contents are left alone", () => {
  assert.equal(patchGeminiPayload({ messages: [] }).patched, 0);
  assert.equal(patchGeminiPayload(undefined).patched, 0);
});

import { Window } from "../src/throttle.ts";
test("throttle: waits when the per-minute request or token budget is full, then lets requests through", () => {
  const w = new Window(3, 100_000);
  assert.equal(w.waitMs(0, 10_000), 0); w.record(0, 10_000);
  w.record(1000, 10_000); w.record(2000, 10_000);
  assert.ok(w.waitMs(3000, 10_000) > 56_000, "4th request in a minute must wait for the first to expire");
  assert.equal(w.waitMs(61_000, 10_000), 0);
  const t = new Window(100, 50_000); t.record(0, 40_000);
  assert.ok(t.waitMs(1000, 20_000) > 0, "token budget exceeded");
});

test("gemini shim: the only change to a request is the added signature field (text, system prompt, tools and roles are byte-identical)", () => {
  const make = () => ({
    model: "gemini-3.5-flash-lite",
    systemInstruction: { parts: [{ text: "You are a coding agent." }] },
    tools: [{ functionDeclarations: [{ name: "bash", description: "run a command", parameters: { type: "object" } }] }],
    contents: [
      { role: "user", parts: [{ text: "fix the bug" }] },
      { role: "model", parts: [{ text: "looking" }, { functionCall: { name: "bash", args: { command: "ls" } } }] },
      { role: "user", parts: [{ functionResponse: { name: "bash", response: { output: "a.py" } } }] },
    ],
    config: { temperature: 0.2 },
  });
  const before = make();
  const after = make();
  const { patched } = patchGeminiPayload(after);
  assert.equal(patched, 1);
  // remove the one field the shim may add, then the two payloads must be identical
  delete (after.contents[1].parts[1] as any).thoughtSignature;
  assert.deepEqual(after, before);
  // running it twice changes nothing more
  const again = make(); patchGeminiPayload(again); assert.equal(patchGeminiPayload(again).patched, 0);
});
