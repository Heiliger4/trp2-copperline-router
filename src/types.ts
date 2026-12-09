// Shared types. Pure data: no Pi imports, so these modules are unit-testable with plain node.

export type Effort = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface Rung {
  rung: number;
  name: string;
  model: string; // "provider/id"
  effort: Effort;
}

export interface FloorRule {
  paths: string[];
  min_rung: number;
  why: string;
}

export interface Policy {
  version: string;
  ladder: Rung[];
  pinned_model: string;
  pinned_effort: Effort;
  default_rung: number;
  cost_ceiling_per_task_usd: number;
  latency_target_ms: number;
  floors: FloorRule[];
  step_up: {
    failed_commands_in_a_row: number;
    failing_tests_after_edit: boolean;
    same_file_edits: number;
    turns_without_progress: number;
  };
  step_down: {
    after_tests_pass: boolean;
    clean_turns: number;
    only_if_switch_pays_back_within_calls: number;
  };
  no_switch: {
    min_calls_between_switches: number;
    max_switches_per_task: number;
  };
  subtasks: {
    enabled: boolean;
    max_per_task: number;
    start_rung_if_no_advice: number;
    timeout_seconds: number;
  };
  engine: string;
}

/** Prices in USD per million tokens, as in Pi's catalogue (model.cost). */
export interface Prices {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  tiers?: Array<{ inputTokensAbove: number; input: number; output: number; cacheRead: number; cacheWrite: number }>;
}

export interface ModelInfo {
  key: string; // provider/id
  provider: string;
  prices: Prices;
  cacheTtlSec: number; // best-effort short-retention lifetime
  effortChangeKeepsCache: boolean;
  /** Does this API report (and bill) cache writes separately? Anthropic Messages: yes. OpenAI-style
   *  chat completions: no — uncached prompt tokens come back as plain input and are billed at the input price. */
  writePremium: boolean;
}

/** Features of the session the engines see. Derived from the transcript and tool results only. */
export interface SessionFeatures {
  callIndex: number; // LLM calls so far in this task
  reason: "user" | "continuation" | "retry" | "direct" | "subtask";
  taskChars: number;
  prefixTokens: number;
  hardWords: number; // count of words like race, deadlock, concurrency, regression, refactor…
  easyWords: number; // typo, rename, docs, readme, bump…
  filesTouched: number;
  failedCommandsInARow: number;
  failedCommandsTotal: number;
  testsFailing: boolean;
  testsEverFailed: boolean;
  testsPassedAfterFailing: boolean;
  maxSameFileEdits: number;
  turnsWithoutProgress: number;
  cleanTurns: number;
  sensitiveTouched: string[]; // names of floors whose paths were touched or named
}

export interface Suggestion {
  rung: number;
  confidence: number; // 0..1
  rationale: string;
}

export interface Engine {
  name: string;
  usesLLM: boolean;
  suggest(f: SessionFeatures, ctx?: unknown): Promise<Suggestion | null>;
}

export interface CacheState {
  lastCallAt: number | null; // ms epoch of last call on this model (or last cache warm)
  cachedPrefixTokens: number; // prompt tokens the provider holds for this model
}

export interface CallEstimate {
  model: string;
  warm: boolean;
  cachedTokens: number;
  uncachedTokens: number;
  outputTokens: number;
  costUsd: number;
  breakdown: { cachedInput: number; uncachedInput: number; output: number };
}

export interface SwitchEstimate {
  stay: CallEstimate;
  switch: CallEstimate | null;
  extraCostOfSwitchNowUsd: number;
  perCallSavingAfterUsd: number;
  paybackCalls: number | null; // null = never pays back
}

export interface PolicyDecision {
  from: Rung | null;
  to: Rung;
  ruleFired: string;
  rulesEvaluated: string[];
  floorRung: number;
  floorReasons: string[];
  switched: boolean;
  kind: "none" | "effort" | "model" | "initial";
  plain: string; // one sentence a human can read
}
