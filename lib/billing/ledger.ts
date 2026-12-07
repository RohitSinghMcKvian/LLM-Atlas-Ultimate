import { getSupabaseServer } from "@/lib/supabase/server";

/**
 * The per-user usage ledger: one row per completed model call by a signed-in
 * user (migration 0016, table `usage_events`).
 *
 * Two tiers, like the operator quota ledger:
 *
 *   * **Supabase**, written with the service-role key (the table has no insert
 *     policy, so a browser can't forge or erase usage). Durable and shared
 *     across server instances.
 *   * **In-process**, when Supabase isn't configured: a map on `globalThis`
 *     (each route compiles into its own module graph, so module scope would
 *     give every route a private ledger). Approximate and per-instance, which
 *     is fine because without Supabase there are no accounts to bill.
 *
 * Neither read nor write ever throws. Usage accounting must never fail the
 * request it is accounting for.
 */

/** Matches the `vertical` check constraint in migration 0016. */
export type UsageVertical = "learn" | "research" | "develop" | "create" | "agents";

export interface UsageEvent {
  userId: string;
  route: string;
  vertical: UsageVertical;
  modelId?: string;
  provider?: string;
  inputTokens: number;
  outputTokens: number;
  costMicroUsd: number;
  /** True when token counts were estimated because the provider sent none. */
  estimated?: boolean;
  /** Ran on the caller's own key: recorded for history, never charged. */
  byok: boolean;
  /** Unique per call. A repeated key is recorded once. */
  idempotencyKey: string;
  /** Epoch ms. Defaults to now. */
  at?: number;
}

interface MemoryRow extends UsageEvent {
  at: number;
}

const MEMORY_KEY = Symbol.for("atlas.billing.usage");
type Host = typeof globalThis & { [MEMORY_KEY]?: Map<string, MemoryRow> };

function memory(): Map<string, MemoryRow> {
  const host = globalThis as Host;
  host[MEMORY_KEY] ??= new Map();
  return host[MEMORY_KEY];
}

/** Test hook. */
export function resetUsageMemory(): void {
  memory().clear();
}

/** Keep the in-process tier bounded: drop rows older than ~40 days once large. */
function sweep(now: number): void {
  const m = memory();
  if (m.size < 10_000) return;
  const cutoff = now - 40 * 86_400_000;
  for (const [k, row] of m) if (row.at < cutoff) m.delete(k);
}

function clampInt(n: number): number {
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** Record one call. Returns where it was written, or "skipped" on bad input. */
export async function recordUsage(e: UsageEvent): Promise<"supabase" | "memory" | "skipped"> {
  if (!e.userId || !e.idempotencyKey) return "skipped";
  const at = e.at ?? Date.now();
  const row = {
    ...e,
    inputTokens: clampInt(e.inputTokens),
    outputTokens: clampInt(e.outputTokens),
    costMicroUsd: clampInt(e.costMicroUsd),
    at,
  };

  const client = getSupabaseServer();
  if (client) {
    try {
      const { error } = await client.from("usage_events").upsert(
        {
          user_id: row.userId,
          route: row.route,
          vertical: row.vertical,
          model_id: row.modelId ?? null,
          provider: row.provider ?? null,
          input_tokens: row.inputTokens,
          output_tokens: row.outputTokens,
          cost_micro_usd: row.costMicroUsd,
          estimated: Boolean(row.estimated),
          byok: row.byok,
          idempotency_key: row.idempotencyKey,
          created_at: new Date(at).toISOString(),
        },
        { onConflict: "idempotency_key", ignoreDuplicates: true },
      );
      if (!error) return "supabase";
    } catch {
      // Fall through to memory so the call is at least counted on this instance.
    }
  }

  const m = memory();
  if (!m.has(row.idempotencyKey)) m.set(row.idempotencyKey, row);
  sweep(at);
  return "memory";
}

/**
 * Allowance spend (micro-USD) for a user since `since`, excluding BYOK calls.
 * Returns 0 when nothing can be read: an unreadable ledger must not lock a
 * paying user out.
 */
export async function spendSince(userId: string, since: number): Promise<number> {
  const client = getSupabaseServer();
  if (client) {
    try {
      const { data, error } = await client.rpc("usage_spend_since", {
        uid: userId,
        since: new Date(since).toISOString(),
      });
      if (!error && data !== null && data !== undefined) return Number(data) || 0;
    } catch {
      // fall through
    }
  }
  let total = 0;
  for (const row of memory().values()) {
    if (row.userId === userId && !row.byok && row.at >= since) total += row.costMicroUsd;
  }
  return total;
}

/** A unique key for one call when the caller has no natural id for it. */
export function newIdempotencyKey(prefix = "call"): string {
  return `${prefix}_${crypto.randomUUID()}`;
}
