"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Gauge, KeyRound, LogIn } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useAccessNotice } from "@/lib/billing/access-notice";
import { getPlan, pricingPageEnabled } from "@/lib/billing/plans";
import { useKeysStore } from "@/lib/store/keys-store";
import { signInUrlFor } from "@/lib/auth/routes";

/**
 * The one dialog for "your plan's allowance is spent" and "sign in to keep
 * going". Mounted once in the shell; any model call that gets a 402
 * `plan_limit` or 401 `auth_required` opens it through `useAccessNotice`.
 */
export function AccessNoticeDialog() {
  const notice = useAccessNotice((s) => s.notice);
  const clear = useAccessNotice((s) => s.clear);
  const openKeys = useKeysStore((s) => s.setKeyModalOpen);
  const pathname = usePathname() ?? "/";

  const open = notice !== null;
  const onOpenChange = (v: boolean) => {
    if (!v) clear();
  };

  if (notice?.kind === "auth_required") {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <div className="mb-1 flex items-center gap-2">
              <span className="grid size-9 place-items-center rounded-xl bg-accent/15 text-accent">
                <LogIn className="size-4" />
              </span>
              <DialogTitle>Sign in to keep going</DialogTitle>
            </div>
            <DialogDescription>
              {notice.message || "This Atlas needs an account to run models."} You can
              also add your own API key and keep working without an account.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => {
                clear();
                openKeys(true);
              }}
            >
              <KeyRound /> Use my own key
            </Button>
            <Button variant="primary" asChild>
              <Link href={signInUrlFor(pathname)} onClick={clear}>
                Sign in
              </Link>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  const upgrade = notice?.kind === "plan_limit" && notice.upgradePlan ? getPlan(notice.upgradePlan) : undefined;
  const current = notice?.kind === "plan_limit" ? getPlan(notice.plan) : undefined;
  const showUpgrade = Boolean(upgrade) && pricingPageEnabled();
  const resets =
    notice?.kind === "plan_limit" && notice.resetsAt
      ? new Date(notice.resetsAt).toLocaleString(undefined, {
          dateStyle: "medium",
          timeStyle: notice.limit === "burst" ? "short" : undefined,
        })
      : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <div className="mb-1 flex items-center gap-2">
            <span className="grid size-9 place-items-center rounded-xl bg-amber/15 text-amber">
              <Gauge className="size-4" />
            </span>
            <DialogTitle>
              {notice?.kind === "plan_limit" && notice.limit === "burst"
                ? "Short-term limit reached"
                : `${current?.name ?? "Plan"} allowance used up`}
            </DialogTitle>
          </div>
          <DialogDescription>
            {notice?.kind === "plan_limit" && notice.limit === "burst"
              ? `You've used a lot in the last few hours. It frees up gradually${resets ? `, fully by ${resets}` : ""}.`
              : `You've used this period's allowance${resets ? `. It resets on ${resets}` : ""}.`}{" "}
            {showUpgrade
              ? `${upgrade!.name} has a larger allowance, or add your own API key to keep going now.`
              : "Add your own API key to keep going now. Calls on your own key never count."}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            variant={showUpgrade ? "ghost" : "primary"}
            onClick={() => {
              clear();
              openKeys(true);
            }}
          >
            <KeyRound /> Use my own key
          </Button>
          {showUpgrade && notice?.kind === "plan_limit" && (
            <Button variant="primary" asChild>
              <Link href={notice.upgradeUrl} onClick={clear}>
                See {upgrade!.name}
              </Link>
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
