import { costMicroUsd, estimateTokens } from "./cost";
import { newIdempotencyKey, recordUsage, type UsageVertical } from "./ledger";

/**
 * Accumulates one model call's usage while it streams, then records it.
 *
 * Routes create a meter after the sign-in gate, feed it the usage event (if the
 * provider sends one) and the streamed text, and call `finish()` once the
 * stream ends, however it ends. Providers that report no usage are recorded
 * with estimated tokens and flagged `estimated`, so the ledger never silently
 * under-counts a model that is quiet about its usage.
 */

export interface MeterOptions {
  userId: string | null | undefined;
  route: string;
  vertical: UsageVertical;
  modelId: string;
  provider?: string;
  byok: boolean;
  /** Text of the request, for the estimate when no usage arrives. */
  promptText: string;
}

export interface Meter {
  usage(u: { promptTokens?: number; completionTokens?: number; imageTokens?: number }): void;
  output(text: string): void;
  provider(id: string): void;
  /** Record the call. Safe to call more than once; records once. Never throws. */
  finish(): Promise<void>;
}

const NOOP: Meter = {
  usage() {},
  output() {},
  provider() {},
  async finish() {},
};

export function startMeter(o: MeterOptions): Meter {
  // Anonymous calls have no account to attribute; the gate decides whether
  // they are allowed at all.
  if (!o.userId) return NOOP;
  const userId = o.userId;
  const key = newIdempotencyKey(o.route.replace(/[^a-z0-9]+/gi, "_"));
  let provider = o.provider;
  let prompt: number | undefined;
  let completion: number | undefined;
  let image: number | undefined;
  let outChars = 0;
  let done = false;

  return {
    usage(u) {
      if (u.promptTokens !== undefined) prompt = u.promptTokens;
      if (u.completionTokens !== undefined) completion = u.completionTokens;
      if (u.imageTokens !== undefined) image = u.imageTokens;
    },
    output(text) {
      outChars += text.length;
    },
    provider(id) {
      provider = id;
    },
    async finish() {
      if (done) return;
      done = true;
      const estimated = prompt === undefined || completion === undefined;
      const inputTokens = prompt ?? estimateTokens(o.promptText);
      const outputTokens = completion ?? Math.ceil(outChars / 4);
      // Nothing came back and nothing was asked: an aborted call before the
      // first byte. Not worth a row.
      if (inputTokens === 0 && outputTokens === 0) return;
      try {
        await recordUsage({
          userId,
          route: o.route,
          vertical: o.vertical,
          modelId: o.modelId,
          provider,
          inputTokens,
          outputTokens,
          costMicroUsd: costMicroUsd({
            modelId: o.modelId,
            promptTokens: inputTokens,
            completionTokens: outputTokens,
            imageTokens: image,
          }),
          estimated,
          byok: o.byok,
          idempotencyKey: key,
        });
      } catch {
        // Accounting never fails the request it accounts for.
      }
    },
  };
}

/** Flatten chat messages to text for the token estimate. */
export function messagesText(messages: readonly { content?: unknown }[]): string {
  let out = "";
  for (const m of messages) {
    const c = m.content;
    if (typeof c === "string") out += c;
    else if (Array.isArray(c)) {
      for (const part of c) {
        if (part && typeof part === "object" && "text" in part && typeof (part as { text: unknown }).text === "string") {
          out += (part as { text: string }).text;
        }
      }
    }
    out += "\n";
  }
  return out;
}
