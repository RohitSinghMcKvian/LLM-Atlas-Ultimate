"use server";

import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { grantsAccess } from "@/lib/billing/provider";
import { billingProvider } from "@/lib/billing/providers";
import { createSupabaseStore } from "@/lib/billing/subscriptions";

/**
 * Send the signed-in customer to their provider's self-service portal (change
 * card, switch plan, cancel). The customer id comes from our own subscription
 * row, never from the form, so nobody can open someone else's portal.
 */
export async function openBillingPortal(): Promise<{ error: string }> {
  const user = await requireUser("/account");
  const store = createSupabaseStore();
  if (!store) return { error: "Billing isn't set up on this deployment." };

  const subs = await store.subscriptionsFor(user.id);
  const sub =
    subs.find((s) => grantsAccess(s.status) && s.providerCustomerId) ?? subs.find((s) => s.providerCustomerId);
  if (!sub?.providerCustomerId) return { error: "There's no subscription to manage yet." };

  const provider = billingProvider(sub.provider);
  let url: string | null = null;
  try {
    url = (await provider?.portalUrl?.(sub.providerCustomerId)) ?? null;
  } catch {
    url = null;
  }
  if (!url) {
    return {
      error:
        sub.provider === "razorpay"
          ? "Manage or cancel this subscription from the link in your Razorpay payment email."
          : "The billing portal is unavailable right now. Try again shortly.",
    };
  }
  redirect(url);
}
