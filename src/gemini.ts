// Gemini 3+ rejects a conversation whose earlier function calls came from another model (HTTP 400,
// "function call is missing a thought_signature"). Pi strips another model's signatures on a model switch.
// Google documents a placeholder value for exactly this case (history transferred from another model).
// This pure function adds it to every history function call that has no signature. It touches nothing else.
export const SKIP_SIGNATURE = "skip_thought_signature_validator";

export function patchGeminiPayload<T>(payload: T): { payload: T; patched: number } {
  const p: any = payload;
  const contents = p?.contents ?? p?.request?.contents;
  if (!Array.isArray(contents)) return { payload, patched: 0 };
  let patched = 0;
  for (const c of contents) {
    if (c?.role !== "model" || !Array.isArray(c.parts)) continue;
    for (const part of c.parts) {
      if (part && part.functionCall && !part.thoughtSignature && !part.thought_signature) {
        part.thoughtSignature = SKIP_SIGNATURE;
        patched++;
      }
    }
  }
  return { payload, patched };
}
