"use server";

import { requireAdmin } from "@/lib/auth/session";
import { createSupabaseGrantStore, grantActive, grantPlan, validateGrant, type GrantRow } from "@/lib/billing/grants";
import { DEFAULT_PLAN, getPlan } from "@/lib/billing/plans";
import { createSupabaseStore, resolvePlan } from "@/lib/billing/subscriptions";

// Manual plan grants. Every action re-checks the admin role itself: the admin
// layout's guard is not something an action can rely on.

export interface GrantView extends GrantRow {
  active: boolean;
}

export interface AccountLookup {
  ok: boolean;
  error?: string;
  user?: { id: string; email: string | null; displayName: string | null };
  plan?: { id: string; name: string; source: string };
  grants?: GrantView[];
}

async function lookup(userId: string, user: NonNullable<AccountLookup["user"]>): Promise<AccountLookup> {
  const store = await createSupabaseGrantStore();
  if (!store) return { ok: false, error: "Supabase isn't configured." };
  const billing = createSupabaseStore();
  const [grants, subs] = await Promise.all([
    store.listGrants(userId),
    billing ? billing.subscriptionsFor(userId) : Promise.resolve([]),
  ]);
  const now = Date.now();
  const resolved = resolvePlan(subs, grants, (id) => getPlan(id)?.rank ?? -1, DEFAULT_PLAN.id, now);
  const plan = getPlan(resolved.planId) ?? DEFAULT_PLAN;
  return {
    ok: true,
    user,
    plan: { id: plan.id, name: plan.name, source: resolved.source },
    grants: grants.map((g) => ({ ...g, active: grantActive(g, now) })),
  };
}

export async function findAccount(email: string): Promise<AccountLookup> {
  await requireAdmin();
  const store = await createSupabaseGrantStore();
  if (!store) return { ok: false, error: "Supabase isn't configured." };
  const clean = email.trim();
  if (!clean.includes("@")) return { ok: false, error: "Enter the account's email address." };
  try {
    const user = await store.findUserByEmail(clean);
    if (!user) return { ok: false, error: "No account with that email." };
    return await lookup(user.id, user);
  } catch {
    return { ok: false, error: "Couldn't search accounts. Check that migrations 0011 and 0017 are applied." };
  }
}

export async function grantPlanAction(
  user: NonNullable<AccountLookup["user"]>,
  form: { planId: string; days: string; reason: string },
): Promise<AccountLookup> {
  const admin = await requireAdmin();
  const v = validateGrant(form);
  if (!v.ok) return { ok: false, error: v.error, user };
  const store = await createSupabaseGrantStore();
  if (!store) return { ok: false, error: "Supabase isn't configured." };
  try {
    await grantPlan(store, user.id, v.grant, admin.id);
    return await lookup(user.id, user);
  } catch {
    return { ok: false, error: "The grant couldn't be saved.", user };
  }
}

export async function endGrantAction(user: NonNullable<AccountLookup["user"]>, grantId: string): Promise<AccountLookup> {
  await requireAdmin();
  const store = await createSupabaseGrantStore();
  if (!store) return { ok: false, error: "Supabase isn't configured." };
  try {
    // Scoped to this user's grants, so a stray id can't end someone else's.
    const mine = (await store.listGrants(user.id)).some((g) => g.id === grantId);
    if (!mine) return { ok: false, error: "That grant isn't on this account.", user };
    await store.endGrant(grantId, new Date().toISOString());
    return await lookup(user.id, user);
  } catch {
    return { ok: false, error: "The grant couldn't be ended.", user };
  }
}
