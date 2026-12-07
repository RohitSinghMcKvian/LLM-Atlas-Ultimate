import { NextRequest } from "next/server";
import { billingProvider } from "@/lib/billing/providers";
import { createSupabaseStore, handleWebhook } from "@/lib/billing/subscriptions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Billing webhooks: POST /api/v1/billing/webhook/{paddle|razorpay}.
 *
 * The body is read as text and verified byte-for-byte before it is parsed;
 * re-serialising JSON would change the bytes and break every signature.
 * Returns 2xx once events are recorded so the provider stops retrying, 401 on
 * a bad signature, and 5xx when the database is unreachable so it retries.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ provider: string }> }) {
  const { provider: id } = await ctx.params;
  const provider = billingProvider(id);
  if (!provider) return Response.json({ error: "Unknown or unconfigured provider" }, { status: 404 });

  const store = createSupabaseStore();
  if (!store) return Response.json({ error: "Billing storage is not configured" }, { status: 503 });

  const raw = await req.text();
  try {
    const result = await handleWebhook(provider, store, raw, req.headers);
    if (!result.ok) return Response.json({ error: result.error }, { status: result.status });
    return Response.json(result);
  } catch {
    return Response.json({ error: "Could not record the event" }, { status: 500 });
  }
}
