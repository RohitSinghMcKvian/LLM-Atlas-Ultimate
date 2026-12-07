import { NextRequest } from "next/server";
import { checkoutEnabled, providerFromEnv, startCheckout } from "@/lib/billing/checkout";
import { createSupabaseStore } from "@/lib/billing/subscriptions";
import { getSessionUser } from "@/lib/auth/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/v1/billing/checkout {planId, interval, currency} → {url}.
 *
 * Sends a signed-in customer to the provider's hosted checkout: Razorpay for
 * INR, the merchant of record (Paddle) for everything else. Off unless
 * ATLAS_BILLING_CHECKOUT is set and the prices are confirmed.
 */
export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const enabled = checkoutEnabled();
  const user = enabled ? await getSessionUser().catch(() => null) : null;
  const origin = process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/+$/, "") || req.nextUrl.origin;

  const result = await startCheckout(body && typeof body === "object" ? body : {}, {
    enabled,
    user,
    store: enabled ? createSupabaseStore() : null,
    providerFor: providerFromEnv,
    origin,
  });
  if (!result.ok) {
    return Response.json({ error: result.error, code: result.code }, { status: result.status, headers: { "cache-control": "no-store" } });
  }
  return Response.json({ url: result.url, provider: result.provider }, { headers: { "cache-control": "no-store" } });
}
