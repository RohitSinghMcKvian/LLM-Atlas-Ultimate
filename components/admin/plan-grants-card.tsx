"use client";

import * as React from "react";
import { Gift, Loader2, Search } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  endGrantAction,
  findAccount,
  grantPlanAction,
  type AccountLookup,
} from "@/app/(workspace)/admin/grant-actions";
import { PLANS } from "@/lib/billing/plans";

const PAID = PLANS.filter((p) => p.prices.USD.monthly > 0);
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

/**
 * Look up an account by email and give it a plan for a while (or for good),
 * with a reason. Grants show alongside subscriptions in the account's plan.
 */
export function PlanGrantsCard() {
  const [email, setEmail] = React.useState("");
  const [result, setResult] = React.useState<AccountLookup | null>(null);
  const [planId, setPlanId] = React.useState<string>(PAID[0]?.id ?? "");
  const [days, setDays] = React.useState("30");
  const [reason, setReason] = React.useState("");
  const [pending, start] = React.useTransition();

  const user = result?.user;
  const run = (fn: () => Promise<AccountLookup>) =>
    start(async () => {
      setResult(await fn());
    });

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <Gift className="size-4 text-muted-foreground" />
          <CardTitle className="text-base">Plan grants</CardTitle>
        </div>
        <CardDescription>
          Give an account a paid plan without a payment: reviewers, trials, or making good after an outage.
          Ending a grant keeps it in the history.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => findAccount(email));
          }}
        >
          <Input
            type="email"
            placeholder="account@example.com"
            aria-label="Account email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <Button type="submit" variant="secondary" disabled={pending || !email.trim()}>
            {pending ? <Loader2 className="animate-spin" /> : <Search />}
            Find
          </Button>
        </form>

        {result?.error && (
          <p role="alert" className="text-sm text-danger">
            {result.error}
          </p>
        )}

        {user && result?.plan && (
          <div className="space-y-4 rounded-xl border border-border p-4">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-medium">{user.displayName || user.email}</span>
              <Badge variant="primary">{result.plan.name}</Badge>
              <span className="text-muted-foreground">from {result.plan.source}</span>
            </div>

            <form
              className="grid gap-2 sm:grid-cols-[auto_6rem_1fr_auto]"
              onSubmit={(e) => {
                e.preventDefault();
                run(() => grantPlanAction(user, { planId, days, reason }));
              }}
            >
              <select
                aria-label="Plan"
                className="h-9 rounded-lg border border-border bg-surface px-2 text-sm"
                value={planId}
                onChange={(e) => setPlanId(e.target.value)}
              >
                {PAID.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <Input aria-label="Days (blank for no expiry)" placeholder="Days" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} />
              <Input aria-label="Reason" placeholder="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
              <Button type="submit" variant="primary" disabled={pending || !reason.trim()}>
                Grant
              </Button>
            </form>

            {result.grants && result.grants.length > 0 && (
              <ul className="divide-y divide-border text-sm">
                {result.grants.map((g) => (
                  <li key={g.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span>
                      <span className="font-medium capitalize">{g.planId}</span>{" "}
                      <span className="text-muted-foreground">
                        {day(g.startsAt)} to {g.expiresAt ? day(g.expiresAt) : "no expiry"}
                        {g.reason ? `, ${g.reason}` : ""}
                      </span>
                    </span>
                    {g.active ? (
                      <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => endGrantAction(user, g.id))}>
                        End now
                      </Button>
                    ) : (
                      <Badge>Ended</Badge>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
