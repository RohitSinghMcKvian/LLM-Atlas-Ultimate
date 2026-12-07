import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PricingTable } from "@/components/pricing/pricing-table";
import { pricesConfirmed, pricingPageEnabled } from "@/lib/billing/plans";
import { checkoutEnabled } from "@/lib/billing/checkout";

export const metadata: Metadata = {
  title: "Pricing",
  description: "Plans for LLM Atlas: learn, research and build with every major model.",
};

// Off unless the deployment sells plans. A self-hosted install has nothing to
// sell, so the route simply does not exist there.
// Read per request: checkout is switched on by env, not at build time.
export const dynamic = "force-dynamic";

export default function PricingPage() {
  if (!pricingPageEnabled()) notFound();

  return (
    <div className="mx-auto max-w-7xl px-4 pb-28 pt-32 sm:px-6">
      <div className="mx-auto max-w-2xl text-center">
        <h1 className="text-balance font-display text-4xl font-semibold tracking-tightest sm:text-5xl">
          One platform for every model
        </h1>
        <p className="mt-4 text-pretty text-muted-foreground">
          Learn, research and build with AI in one workspace. Start free, and upgrade when you need more
          usage or the premium models.
        </p>
        {!pricesConfirmed && (
          <p className="mt-4 text-sm text-muted-foreground">
            Paid plans are opening soon. Join the waitlist and we&apos;ll email you when they launch.
          </p>
        )}
      </div>

      <div className="mt-12">
        <PricingTable confirmed={pricesConfirmed} checkout={checkoutEnabled()} />
      </div>

      <p className="mx-auto mt-10 max-w-2xl text-center text-xs text-muted-foreground">
        Prices exclude applicable taxes. Usage allowances reset each billing period and are shared across all
        workspaces. Requests that use your own API key don&apos;t count against your allowance.
      </p>
    </div>
  );
}
