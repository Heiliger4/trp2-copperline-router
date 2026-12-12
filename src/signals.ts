// Signals from the run itself, read from the conversation Pi is about to send.
// Pure function of the transcript: the same messages always give the same features,
// so a decision can be replayed from the trace.

import { floorsForPath } from "./policy.ts";
import type { Policy, SessionFeatures } from "./types.ts";

const TEST_CMD = /\b(pytest|py\.test|tox|nox|unittest|npm (run )?test|yarn test|pnpm test|jest|vitest|go test|cargo test|mvn test|gradle test|make test|rspec|phpunit)\b/i;
const TEST_FAIL = /\b\d+ (failed|errors?)\b|\bFAILED\b|\bFAIL:|AssertionError|Traceback \(most recent call last\)/;
const TEST_PASS = /\b\d+ passed\b|\bOK\b(\s*\(|$)|\btests? passed\b|\bPASS\b/m;
const EXIT_NONZERO = /exit(?:ed)?(?: with)? (?:code|status)[:\s]+([1-9]\d*)/i;
const HARD = /\b(race|deadlock|concurren\w*|thread\w*|async\w*|regression|refactor\w*|performance|memory leak|segfault|flaky|intermittent|migration|security|vulnerab\w*|cross-cutting|architecture|algorithm|parser|compiler|numerical|precision)\b/gi;
const EASY = /\b(typo|rename|readme|docs?|documentation|comment|bump|version|lint|format\w*|spelling|log message|deprecat\w*)\b/gi;
const PATHISH = /(?:^|[\s`'"(])((?:[\w.-]+\/)+[\w.-]*)/g;

type Msg = { role: string; content?: any; toolName?: string; isError?: boolean; usage?: any; toolCallId?: string };

export function textOf(content: any): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((b: any) => (b?.type === "text" ? b.text : "")).join("\n");
}

export interface SignalOptions {
  /** Index into messages of the last switch; signals that "reset" count only after it. */
  sinceMessageIndex?: number;
  reason?: SessionFeatures["reason"];
  callIndex?: number;
}

export function extractFeatures(policy: Policy, messages: readonly Msg[], opt: SignalOptions = {}): SessionFeatures {
  const since = opt.sinceMessageIndex ?? 0;
  const userText = messages.filter((m) => m.role === "user").map((m) => textOf(m.content)).join("\n");
  const firstUser = textOf(messages.find((m) => m.role === "user")?.content ?? "");

  const editCounts = new Map<string, number>();
  const touched = new Set<string>();
  const sensitive = new Set<string>();
  const callArgs = new Map<string, { name: string; args: any }>();

  let failedInARow = 0;
  let failedTotal = 0;
  let testsFailing = false;
  let testsEverFailed = false;
  let passedAfterFail = false;
  let turnsNoProgress = 0;
  let cleanTurns = 0;

  const notePath = (p: unknown) => {
    if (typeof p !== "string" || !p) return;
    touched.add(p);
    for (const id of floorsForPath(policy, p)) sensitive.add(id);
  };

  // Paths named in what the user (or ticket) wrote can RAISE a floor. Nothing can lower one.
  for (const m of userText.matchAll(PATHISH)) for (const id of floorsForPath(policy, m[1])) sensitive.add(id);

  messages.forEach((m, idx) => {
    if (m.role === "assistant" && Array.isArray(m.content)) {
      let progressThisTurn = false;
      let troubleThisTurn = false;
      for (const b of m.content) {
        if (b?.type !== "toolCall") continue;
        callArgs.set(b.id, { name: b.name, args: b.arguments ?? {} });
        const a = b.arguments ?? {};
        notePath(a.path ?? a.file_path ?? a.filePath);
        if (typeof a.command === "string") for (const mm of a.command.matchAll(PATHISH)) for (const id of floorsForPath(policy, mm[1])) sensitive.add(id);
      }
      // progress/trouble for this turn is decided by the tool results that follow it
      const results = collectResults(messages, idx);
      for (const r of results) {
        const call = callArgs.get(r.toolCallId ?? "");
        const name = r.toolName ?? call?.name ?? "";
        const out = textOf(r.content);
        const cmd: string = call?.args?.command ?? "";
        const exitBad = r.isError === true || EXIT_NONZERO.test(out);
        if (name === "edit" || name === "write") {
          const p = call?.args?.path ?? call?.args?.file_path;
          if (!r.isError && typeof p === "string") {
            editCounts.set(p, (editCounts.get(p) ?? 0) + 1);
            progressThisTurn = true;
          }
        }
        if (name === "bash") {
          const isTest = TEST_CMD.test(cmd);
          if (isTest) {
            const failed = exitBad || TEST_FAIL.test(out);
            if (failed) {
              testsFailing = true;
              testsEverFailed = true;
              troubleThisTurn = true;
            } else if (TEST_PASS.test(out)) {
              if (testsFailing && idx >= since) passedAfterFail = true;
              testsFailing = false;
              progressThisTurn = true;
            }
          }
          if (exitBad) {
            failedInARow++;
            failedTotal++;
            troubleThisTurn = true;
          } else failedInARow = 0;
        }
      }
      // Before the first edit the agent is reading and searching: that is exploring, not being stuck (v1.3 counted it as
      // "no progress" and stepped up to the top rung by call 5 on every task). "No progress" now means: it has edited
      // something and then made no new edit and no passing test run for N turns, or a turn that went wrong.
      const exploring = editCounts.size === 0 && !troubleThisTurn;
      turnsNoProgress = progressThisTurn || exploring ? 0 : turnsNoProgress + 1;
      if (idx >= since) cleanTurns = troubleThisTurn ? 0 : cleanTurns + 1;
    }
  });

  return {
    callIndex: opt.callIndex ?? messages.filter((m) => m.role === "assistant").length,
    reason: opt.reason ?? "continuation",
    taskChars: firstUser.length,
    prefixTokens: estimatePromptTokens(messages),
    hardWords: (firstUser.match(HARD) ?? []).length,
    easyWords: (firstUser.match(EASY) ?? []).length,
    filesTouched: [...editCounts.keys()].length,
    failedCommandsInARow: failedInARow,
    failedCommandsTotal: failedTotal,
    testsFailing,
    testsEverFailed,
    testsPassedAfterFailing: passedAfterFail,
    maxSameFileEdits: Math.max(0, ...editCounts.values()),
    turnsWithoutProgress: turnsNoProgress,
    cleanTurns,
    sensitiveTouched: [...sensitive].sort(),
  };
}

function collectResults(messages: readonly Msg[], assistantIdx: number): Msg[] {
  const out: Msg[] = [];
  for (let i = assistantIdx + 1; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === "toolResult") out.push(m);
    else if (m.role === "assistant" || m.role === "user") break;
  }
  return out;
}

/**
 * Prompt size for the next call: the last reported prompt size (input + cache read + cache write)
 * plus ~4 characters per token for everything appended after that response.
 */
export function estimatePromptTokens(messages: readonly Msg[]): number {
  let lastIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "assistant" && m.usage && (m.usage.input || m.usage.cacheRead || m.usage.cacheWrite)) {
      lastIdx = i;
      break;
    }
  }
  let base = 0;
  let chars = 0;
  if (lastIdx >= 0) {
    const u = messages[lastIdx].usage;
    base = (u.input ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0) + (u.output ?? 0);
  }
  for (let i = lastIdx + 1; i < messages.length; i++) chars += JSON.stringify(messages[i].content ?? "").length;
  return Math.round(base + chars / 4);
}
