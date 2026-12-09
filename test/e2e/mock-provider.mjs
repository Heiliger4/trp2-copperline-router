// Mock OpenAI-compatible provider for end-to-end tests of the router inside real Pi.
// NOT a model: it follows a fixed script so routing behaviour is reproducible.
// It simulates prefix prompt caching per model (cached = common prefix with that model's previous
// prompt, in 64-token blocks, only within CACHE_TTL_S) and logs every request it receives,
// so the test can check which model each call really reached and compare reported usage with estimates.
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";

const PORT = Number(process.env.MOCK_PORT ?? 8765);
const TTL = Number(process.env.CACHE_TTL_S ?? 20) * 1000;
const EFFORT_BREAKS_CACHE = process.env.EFFORT_BREAKS_CACHE !== "0";
const LOG = process.env.MOCK_LOG ?? "/tmp/mock-requests.jsonl";
const cache = new Map(); // model -> { prompt, at, effort }
let mainStep = 0;

const toks = (s) => Math.ceil(s.length / 4);
function commonPrefix(a, b) {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return i;
}
const text = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => b.text ?? "").join("") : "");

function brain(body) {
  const msgs = body.messages ?? [];
  const all = msgs.map((m) => text(m.content)).join("\n");
  const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
  if (/# Sub-task:/.test(all)) return { text: "Sub-task report: wrote test_rounding in test.js; acceptance `npm test` passed (3 passed)." };
  if (!hasTools) return { text: "## Summary\nUser asked to fix calc rounding. Tests failed, fix written, tests pass." };
  // Step = number of main-agent requests so far (NOT the message count, which compaction shrinks).
  const step = mainStep++;
  const script = [
    { tool: "bash", args: { command: "npm test" } },
    { tool: "bash", args: { command: "node check.js" } },
    { tool: "write", args: { path: "calc.js", content: "exports.round2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;\n" } },
    { tool: "bash", args: { command: "npm test" } },
    { tool: "bash", args: { command: `sleep ${Number(process.env.IDLE_S ?? 25)} && echo idle-done` } },
    { tool: "delegate_subtask", args: { title: "regression test", goal: "Add a regression test for round2(1.005)", known_facts: ["round2 is in calc.js", "npm test runs test.js"], files: ["calc.js", "test.js"], constraints: ["do not change calc.js"], acceptance: "npm test passes" } },
    { tool: "bash", args: { command: "npm test" } },
    { text: "Fixed: round2 now adds Number.EPSILON before rounding; all tests pass." },
  ];
  return script[Math.min(step, script.length - 1)];
}

function sse(res, obj) {
  res.write(`data: ${JSON.stringify(obj)}\n\n`);
}

createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    if (!req.url.includes("/chat/completions")) {
      res.writeHead(404).end();
      return;
    }
    const body = JSON.parse(raw || "{}");
    const now = Date.now();
    const model = body.model;
    const effort = body.reasoning_effort ?? null;
    const promptStr = JSON.stringify({ tools: body.tools ?? [], messages: body.messages ?? [] });
    const prev = cache.get(model);
    let cachedChars = 0;
    let why = "no previous prompt for this model";
    if (prev) {
      if (now - prev.at > TTL) why = `expired (${Math.round((now - prev.at) / 1000)}s > ${TTL / 1000}s)`;
      else if (EFFORT_BREAKS_CACHE && prev.effort !== effort) why = `effort changed ${prev.effort}→${effort}`;
      else {
        cachedChars = commonPrefix(prev.prompt, promptStr);
        why = "prefix hit";
      }
    }
    const promptTokens = toks(promptStr);
    const cached = Math.floor(toks(promptStr.slice(0, cachedChars)) / 64) * 64;
    cache.set(model, { prompt: promptStr, at: now, effort });
    const step = brain(body);
    const completionTokens = step.text ? toks(step.text) : 40;
    appendFileSync(LOG, JSON.stringify({ at: new Date(now).toISOString(), model, reasoning_effort: effort, n_messages: (body.messages ?? []).length, n_tools: (body.tools ?? []).length, tool_names: (body.tools ?? []).map((t) => t.function?.name), prompt_tokens: promptTokens, cached_tokens: cached, cache_why: why, reply: step.tool ?? "text" }) + "\n");

    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    const id = "chatcmpl-" + now;
    const base = { id, object: "chat.completion.chunk", created: Math.floor(now / 1000), model };
    sse(res, { ...base, choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] });
    if (step.text) {
      sse(res, { ...base, choices: [{ index: 0, delta: { content: step.text }, finish_reason: null }] });
      sse(res, { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
    } else {
      sse(res, { ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_" + now, type: "function", function: { name: step.tool, arguments: JSON.stringify(step.args) } }] }, finish_reason: null }] });
      sse(res, { ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
    }
    sse(res, { ...base, choices: [], usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens, prompt_tokens_details: { cached_tokens: cached } } });
    res.write("data: [DONE]\n\n");
    res.end();
  });
}).listen(PORT, () => console.error(`mock provider on :${PORT}, ttl ${TTL / 1000}s, effort-breaks-cache ${EFFORT_BREAKS_CACHE}`));
