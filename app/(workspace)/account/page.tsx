import type { Metadata } from "next";
import Link from "next/link";
import { CheckCircle2, Gauge } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { ManageBillingButton } from "@/components/account/manage-billing-button";
import { requireUser } from "@/lib/auth/session";
import { accountSummary, percentUsed } from "@/lib/billing/account";
import { plansEnforced } from "@/lib/billing/entitle";
import { pricingPageEnabled } from "@/lib/billing/plans";

export const metadata: Metadata = { title: "Plan and usage" };
export const dynamic = "force-dynamic";

const dateFmt = (iso: string | number, withTime = false) =>
  new Date(iso).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    ...(withTime ? { hour: "2-digit", minute: "2-digit", timeZone: "UTC", timeZoneName: "short" } : { timeZone: "UTC" }),
  });

const SOURCE_LABEL = { subscription: "Subscription", grant: "Granted", default: "Free" } as const;

const STATUS_TONE: Record<string, "success" | "warning" | "danger" | "default"> = {
  active: "success",
  trialing: "success",
  past_due: "warning",
  paused: "warning",
  canceled: "danger",
  incomplete: "default",
};

export default async function AccountPage({
  searchParams,
}: {
  searchParams: Promise<{ checkout?: string }>;
}) {
  const user = await requireUser("/account");
  const [{ checkout }, s] = await Promise.all([searchParams, accountSummary(user.id)]);
  const a = s.allowance;
  const periodPct = percentUsed(a.periodSpent, a.periodLimit);
  const burstPct = percentUsed(a.burstSpent, a.burstLimit);
  const enforced = plansEnforced();

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-6">
      <div className="flex items-start gap-3">
        <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-accent/15 text-accent">
          <Gauge className="size-5" />
        </span>
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-semibold tracking-tight">Plan and usage</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Signed in as <span className="text-foreground">{user.email ?? "you"}</span>.
          </p>
        </div>
      </div>

      {checkout === "success" && (
        <p
          role="status"
          className="mt-6 flex items-start gap-2 rounded-xl border border-success/30 bg-success/10 p-3.5 text-sm"
        >
          <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" />
          Thanks! Your payment went through. Your plan updates here as soon as the payment provider confirms it,
          usually within a minute.
        </p>
      )}

      <Card className="mt-8">
        <CardHeader>
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle className="text-lg">{s.plan.name}</CardTitle>
            <Badge variant={s.plan.source === "default" ? "default" : "primary"}>{SOURCE_LABEL[s.plan.source]}</Badge>
            {s.subscription && (
              <Badge variant={STATUS_TONE[s.subscription.status] ?? "default"} className="capitalize">
                {s.subscription.status.replace("_", " ")}
              </Badge>
            )}
          </div>
          <CardDescription>
            {s.subscription?.currentPeriodEnd
              ? s.subscription.cancelAtPeriodEnd || s.subscription.status === "canceled"
                ? `Ends on ${dateFmt(s.subscription.currentPeriodEnd)}. You keep ${s.plan.name} until then.`
                : `Renews on ${dateFmt(s.subscription.currentPeriodEnd)}, billed ${s.subscription.interval === "year" ? "yearly" : "monthly"} in ${s.subscription.currency}.`
              : s.plan.source === "grant"
                ? s.plan.until
                  ? `Granted until ${dateFmt(s.plan.until)}.`
                  : "Granted by an administrator."
                : "The free plan. Upgrade any time for more usage and the premium models."}
            {s.subscription?.status === "past_due" &&
              " Your last payment didn't go through. Update your payment method to keep your plan."}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-3">
          {s.subscription?.manageable && <ManageBillingButton />}
          {s.upgrade && pricingPageEnabled() && (
            <Button asChild variant={s.subscription ? "ghost" : "primary"}>
              <Link href="/pricing">See {s.upgrade.name} and other plans</Link>
            </Button>
          )}
        </CardContent>
      </Card>

      <Card className="mt-4">
        <CardHeader>
          <CardTitle className="text-base">Usage</CardTitle>
          <CardDescription>
            Calls on Atlas&apos;s keys count toward your plan. Calls on your own API keys never do.
            {!enforced && " Limits aren't enforced on this deployment yet, so this is for your information."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div>
            <div className="flex items-baseline justify-between text-sm">
              <span className="font-medium">This period</span>
              <span className="tabular-nums text-muted-foreground">{periodPct}% used</span>
            </div>
            <Progress value={periodPct / 100} tone="budget" className="mt-2" label="Period allowance used" />
            <p className="mt-1.5 text-xs text-muted-foreground">Resets on {dateFmt(a.periodResetsAt)}.</p>
          </div>
          <div>
            <div className="flex items-baseline justify-between text-sm">
              <span className="font-medium">Last {a.burstWindowHours} hours</span>
              <span className="tabular-nums text-muted-foreground">{burstPct}% used</span>
            </div>
            <Progress value={burstPct / 100} tone="budget" className="mt-2" label="Short-term allowance used" />
            <p className="mt-1.5 text-xs text-muted-foreground">
              A rolling window, so heavy use frees up gradually over {a.burstWindowHours} hours.
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
