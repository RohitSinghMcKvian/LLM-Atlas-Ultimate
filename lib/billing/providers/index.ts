import type { BillingProvider, ProviderId } from "../provider";
import { createFakeProvider } from "./fake";
import { paddleFromEnv } from "./paddle";
import { razorpayFromEnv } from "./razorpay";

/**
 * Build the configured provider for an id, or null when its credentials are
 * not set. The fake provider exists only when ATLAS_BILLING_FAKE_SECRET is set,
 * which only tests and the e2e suite do.
 */
export function billingProvider(
  id: string,
  env: Record<string, string | undefined> = process.env,
): BillingProvider | null {
  switch (id as ProviderId) {
    case "paddle":
      return paddleFromEnv(env);
    case "razorpay":
      return razorpayFromEnv(env);
    case "fake": {
      const secret = env.ATLAS_BILLING_FAKE_SECRET?.trim();
      return secret ? createFakeProvider({ secret }) : null;
    }
    default:
      return null;
  }
}
