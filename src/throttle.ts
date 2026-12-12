// Client-side rate limiter for free-tier providers. Pi treats a "quota exceeded" 429 as final, so a free tier that
// allows N requests and T input tokens per minute has to be respected BEFORE the request is sent.
// It only delays requests. It never changes a request, a model or what the agent sees.
// Limits come from the Google AI Studio dashboard (Gemini 3.5 Flash-Lite, free tier: 15 requests/min, 250K input tokens/min)
// with headroom. One limiter only knows its own process, so two runs must not share a Google project. Override with THROTTLE_GOOGLE_RPM / THROTTLE_GOOGLE_TPM.
const RPM = Number(process.env.THROTTLE_GOOGLE_RPM ?? 10);
const TPM = Number(process.env.THROTTLE_GOOGLE_TPM ?? 150_000);
const WINDOW_MS = 60_000;

import { appendFileSync, existsSync } from "node:fs";
const LOG = existsSync("/logs/agent") ? "/logs/agent/throttle.jsonl" : undefined;
function dbg(rec: any) { if (LOG) try { appendFileSync(LOG, JSON.stringify({ ts: Date.now(), ...rec }) + "\n"); } catch {} }

export function isGooglePayload(p: any): boolean {
  return Array.isArray(p?.contents) || Array.isArray(p?.request?.contents);
}

export class Window {
  events: { t: number; tokens: number }[] = [];
  rpm: number;
  tpm: number;
  constructor(rpm: number, tpm: number) { this.rpm = rpm; this.tpm = tpm; }
  /** Milliseconds to wait before a request of `tokens` can be sent (0 = now). */
  waitMs(now: number, tokens: number): number {
    this.events = this.events.filter((e) => now - e.t < WINDOW_MS);
    const n = this.events.length;
    let sum = this.events.reduce((s, e) => s + e.tokens, 0);
    if (n < this.rpm && sum + tokens <= this.tpm) return 0;
    // wait until enough old events leave the window
    let i = 0, count = n, total = sum;
    while (i < this.events.length && (count >= this.rpm || total + tokens > this.tpm)) {
      count--; total -= this.events[i].tokens; i++;
    }
    return Math.max(1, (this.events[Math.min(i, this.events.length) - 1]?.t ?? now) + WINDOW_MS - now + 250);
  }
  record(now: number, tokens: number) { this.events.push({ t: now, tokens }); }
}

export function installThrottle(pi: any, log?: (rec: any) => void) {
  const win = new Window(RPM, TPM);
  let lastInput = 40_000; // tokens of the previous request, used as the estimate for the next (prompts only grow)
  pi.on("message_end", (event: any) => {
    const u = event?.message?.usage;
    if (event?.message?.role === "assistant" && u) lastInput = Math.max(1000, (u.input ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0));
  });
  pi.on("before_provider_request", async (event: any) => {
    const isG = isGooglePayload(event?.payload);
    dbg({ ev: "before_provider_request", google: isG, keys: Object.keys(event?.payload ?? {}).slice(0, 8) });
    if (!isG) return undefined;
    // The previous prompt can be far smaller than this one (a single tool output can add 50K+ tokens), so also size
    // the request from its own payload: about 3 characters per token is a safe upper estimate for code.
    const payloadEst = Math.ceil(JSON.stringify(event.payload).length / 3);
    const est = Math.min(Math.max(lastInput + 2000, payloadEst), TPM);
    let waited = 0;
    for (let guard = 0; guard < 200; guard++) {
      const w = win.waitMs(Date.now(), est);
      if (w <= 0) break;
      await new Promise((r) => setTimeout(r, Math.min(w, 5000)));
      waited += Math.min(w, 5000);
    }
    win.record(Date.now(), est);
    dbg({ ev: "sent", est, waited });
    if (waited > 0) log?.({ type: "throttle_wait", waited_ms: waited, rpm_limit: RPM, tpm_limit: TPM });
    return undefined;
  });
}
