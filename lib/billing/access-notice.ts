import { create } from "zustand";

/**
 * Account-level refusals from the API, shown once, app-wide.
 *
 * Two server responses are about the account rather than the request: a 402
 * `plan_limit` (the plan's allowance is spent) and a 401 `auth_required` (this
 * deployment needs sign-in). Every surface that calls a model can hit them, so
 * the SSE client reports them here and one dialog in the shell explains what
 * to do, instead of each surface inventing its own red banner.
 */
export type AccessNotice =
  | {
      kind: "plan_limit";
      message: string;
      limit: "period" | "burst";
      plan: string;
      resetsAt: string | null;
      upgradePlan: string | null;
      upgradeUrl: string;
    }
  | { kind: "auth_required"; message: string };

/** Read a notice out of an error response body. Null for every other error. */
export function accessNoticeFrom(status: number, body: unknown): AccessNotice | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const message = typeof b.error === "string" ? b.error : "";
  if (status === 402 && b.code === "plan_limit") {
    return {
      kind: "plan_limit",
      message,
      limit: b.limit === "burst" ? "burst" : "period",
      plan: typeof b.plan === "string" ? b.plan : "free",
      resetsAt: typeof b.resetsAt === "string" ? b.resetsAt : null,
      upgradePlan: typeof b.upgradePlan === "string" ? b.upgradePlan : null,
      // Only ever a same-site path: this is rendered as a link.
      upgradeUrl: typeof b.upgradeUrl === "string" && b.upgradeUrl.startsWith("/") && !b.upgradeUrl.startsWith("//") ? b.upgradeUrl : "/pricing",
    };
  }
  if (status === 401 && b.code === "auth_required") {
    return { kind: "auth_required", message };
  }
  return null;
}

interface AccessNoticeState {
  notice: AccessNotice | null;
  show(n: AccessNotice): void;
  clear(): void;
}

export const useAccessNotice = create<AccessNoticeState>((set) => ({
  notice: null,
  show: (notice) => set({ notice }),
  clear: () => set({ notice: null }),
}));

/** Report an error response; true when it was an account-level notice. */
export function reportAccessError(status: number, body: unknown): boolean {
  const n = accessNoticeFrom(status, body);
  if (!n) return false;
  useAccessNotice.getState().show(n);
  return true;
}

/** True for errors the access dialog already explains. */
export function isAccessCode(code: string | undefined): boolean {
  return code === "plan_limit" || code === "auth_required";
}
