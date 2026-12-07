import { messageCostUsd } from "@/lib/chat/cost";

/**
 * Turn a model call's token usage into an integer cost in micro-USD.
 *
 * The rate table is the catalog (`messageCostUsd`), so this charges what the
 * model lists at, whether the call ran on the operator's key or on a free
 * route. A free route still has a real list price; using it keeps allowances
 * comparable across models instead of making "free" calls unlimited.
 *
 * Integers because a month of fractional-cent rows summed as floats drifts;
 * a bigint column of micro-dollars never does.
 */

export interface CallUsage {
  modelId?: string;
  promptTokens?: number;
  completionTokens?: number;
  imageTokens?: number;
}

/** Rough token count for text when a provider reports no usage. */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  // ~4 characters per token for English prose and code; deliberately a little
  // generous so an estimated row is never cheaper than the real one by much.
  return Math.ceil(text.length / 4);
}

export function costMicroUsd(u: CallUsage): number {
  const usd = messageCostUsd(u.modelId, u.promptTokens, u.completionTokens, u.imageTokens);
  if (!Number.isFinite(usd) || usd <= 0) return 0;
  // Round up: a call that cost anything at all costs at least one micro-dollar.
  return Math.ceil(usd * 1_000_000);
}

/** Micro-USD as a display string: "$0.0042", "$1.25". */
export function formatMicroUsd(micro: number): string {
  const usd = micro / 1_000_000;
  if (usd <= 0) return "$0";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}
