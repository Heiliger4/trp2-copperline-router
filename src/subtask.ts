// Level 2 routing: a sub-task handed to a FRESH context with a written spec.
// The child is a separate `pi` process with NO extensions (so it cannot recurse into the router),
// no session file, and a prompt built only from the spec below. It never sees the parent's history.
// This is the one place the plugin assembles context.

import { spawn } from "node:child_process";

export interface SubtaskSpec {
  title: string;
  goal: string;
  known_facts: string[]; // what the parent already established (so the child need not rediscover it)
  files: string[]; // files the child should start from
  constraints: string[]; // what it must not do
  acceptance: string; // how the child knows it is done (e.g. a test command)
}

export function renderSpec(s: SubtaskSpec): string {
  const list = (xs: string[]) => (xs.length ? xs.map((x) => `- ${x}`).join("\n") : "- (none)");
  return [
    `# Sub-task: ${s.title}`,
    `You are working on one delegated sub-task in a fresh context. You do not have the parent conversation.`,
    `## Goal\n${s.goal}`,
    `## Already known (do not re-investigate)\n${list(s.known_facts)}`,
    `## Start from these files\n${list(s.files)}`,
    `## Constraints\n${list(s.constraints)}`,
    `## Done when\n${s.acceptance}`,
    `When finished, reply with: what you changed (files), the result of the acceptance check, and anything left undone.`,
  ].join("\n\n");
}

export interface ChildUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  costTotal: number;
  calls: number;
  provider?: string;
  model?: string;
}

export async function runChild(args: {
  piBin: string;
  piArgsPrefix?: string[];
  cwd: string;
  model: string; // provider/id
  effort: string;
  prompt: string;
  timeoutSec: number;
  signal?: AbortSignal;
}): Promise<{ text: string; usage: ChildUsage; exitCode: number | null; stderr: string }> {
  const [provider, ...rest] = args.model.split("/");
  const cliArgs = [...(args.piArgsPrefix ?? []), "--mode", "json", "-p", "--no-session", "--no-extensions", "--provider", provider, "--model", rest.join("/"), "--thinking", args.effort, args.prompt];
  return await new Promise((resolve) => {
    const proc = spawn(args.piBin, cliArgs, { cwd: args.cwd, env: { ...process.env, COPPERLINE_CHILD: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    const usage: ChildUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costTotal: 0, calls: 0 };
    let text = "";
    let buf = "";
    let stderr = "";
    const onLine = (line: string) => {
      if (!line.trim()) return;
      let ev: any;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      if (ev.type === "message_end" && ev.message?.role === "assistant") {
        const u = ev.message.usage ?? {};
        usage.input += u.input ?? 0;
        usage.output += u.output ?? 0;
        usage.cacheRead += u.cacheRead ?? 0;
        usage.cacheWrite += u.cacheWrite ?? 0;
        usage.costTotal += u.cost?.total ?? 0;
        usage.calls++;
        usage.provider = ev.message.provider;
        usage.model = ev.message.model;
        const t = (ev.message.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n");
        if (t) text = t;
      }
    };
    proc.stdout.on("data", (d) => {
      buf += d.toString("utf8");
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        onLine(buf.slice(0, i).replace(/\r$/, ""));
        buf = buf.slice(i + 1);
      }
    });
    proc.stderr.on("data", (d) => (stderr += d.toString("utf8")).slice(-8000));
    const timer = setTimeout(() => proc.kill("SIGTERM"), args.timeoutSec * 1000);
    args.signal?.addEventListener("abort", () => proc.kill("SIGTERM"));
    proc.on("close", (code) => {
      clearTimeout(timer);
      if (buf) onLine(buf);
      resolve({ text, usage, exitCode: code, stderr: stderr.slice(-4000) });
    });
    proc.on("error", (e) => {
      clearTimeout(timer);
      resolve({ text: "", usage, exitCode: -1, stderr: String(e) });
    });
  });
}
