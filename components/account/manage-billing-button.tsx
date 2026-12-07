"use client";

import * as React from "react";
import { ExternalLink, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { openBillingPortal } from "@/app/(workspace)/account/actions";

/** Opens the provider's portal; shows the reason when there isn't one. */
export function ManageBillingButton() {
  const [pending, start] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  return (
    <div>
      <Button
        variant="outline"
        disabled={pending}
        onClick={() =>
          start(async () => {
            setError(null);
            const r = await openBillingPortal();
            if (r?.error) setError(r.error);
          })
        }
      >
        {pending ? <Loader2 className="animate-spin" /> : <ExternalLink />}
        Manage billing
      </Button>
      {error && (
        <p role="alert" className="mt-2 text-xs text-muted-foreground">
          {error}
        </p>
      )}
    </div>
  );
}
