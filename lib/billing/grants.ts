import { getPlan } from "./plans";

/**
 * Manual plan grants, from the admin page: comp a reviewer, extend a trial,
 * make good after an outage. A grant is a row in `entitlement_grants`, and
 * `resolvePlan` already counts unexpired grants alongside subscriptions, so
 * granting needs no other change to take effect.
 *
 * Revoking ends a grant now instead of deleting it, so the history of who was
 * given what, by whom and why, stays.
 */

export interface GrantRow {
  id: string;
  userId: string;
  planId: string;
  reason: string | null;
  grantedBy: string | null;
  startsAt: string;
  expiresAt: string | null;
  createdAt: string;
}

export interface GrantAdminStore {
  findUserByEmail(email: string): Promise<{ id: string; email: string | null; displayName: string | null } | null>;
  listGrants(userId: string): Promise<GrantRow[]>;
  insertGrant(g: Omit<GrantRow, "id" | "createdAt">): Promise<GrantRow>;
  /** End a grant at `at` (or delete it if it hasn't started yet). */
  endGrant(id: string, at: string): Promise<void>;
}

export const MAX_GRANT_DAYS = 366;

export type GrantInput = { planId: unknown; days: unknown; reason: unknown };
export type ValidGrant = { planId: string; days: number | null; reason: string };

/** Check an admin's grant form. Days blank means no expiry. */
export function validateGrant(input: GrantInput): { ok: true; grant: ValidGrant } | { ok: false; error: string } {
  const planId = typeof input.planId === "string" ? input.planId : "";
  const plan = getPlan(planId);
  if (!plan) return { ok: false, error: "Choose a plan." };
  if (plan.prices.USD.monthly === 0) return { ok: false, error: "Everyone already has the Free plan." };

  const rawDays = typeof input.days === "string" ? input.days.trim() : input.days;
  let days: number | null = null;
  if (rawDays !== "" && rawDays !== null && rawDays !== undefined) {
    const n = Number(rawDays);
    if (!Number.isInteger(n) || n < 1 || n > MAX_GRANT_DAYS) {
      return { ok: false, error: `Days must be a whole number from 1 to ${MAX_GRANT_DAYS}, or blank for no expiry.` };
    }
    days = n;
  }

  const reason = typeof input.reason === "string" ? input.reason.trim().slice(0, 300) : "";
  if (!reason) return { ok: false, error: "Add a reason, so the grant can be understood later." };
  return { ok: true, grant: { planId: plan.id, days, reason } };
}

export async function grantPlan(
  store: GrantAdminStore,
  userId: string,
  grant: ValidGrant,
  grantedBy: string,
  now: number = Date.now(),
): Promise<GrantRow> {
  return store.insertGrant({
    userId,
    planId: grant.planId,
    reason: grant.reason,
    grantedBy,
    startsAt: new Date(now).toISOString(),
    expiresAt: grant.days ? new Date(now + grant.days * 86_400_000).toISOString() : null,
  });
}

/** Whether a grant is in force at `now`. */
export function grantActive(g: Pick<GrantRow, "startsAt" | "expiresAt">, now: number = Date.now()): boolean {
  return Date.parse(g.startsAt) <= now && (!g.expiresAt || Date.parse(g.expiresAt) > now);
}

export function createMemoryGrantStore(
  users: { id: string; email: string | null; displayName?: string | null }[] = [],
): GrantAdminStore & { rows: GrantRow[] } {
  const rows: GrantRow[] = [];
  return {
    rows,
    async findUserByEmail(email) {
      const u = users.find((x) => x.email?.toLowerCase() === email.trim().toLowerCase());
      return u ? { id: u.id, email: u.email, displayName: u.displayName ?? null } : null;
    },
    async listGrants(userId) {
      return rows.filter((r) => r.userId === userId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
    async insertGrant(g) {
      const row: GrantRow = { ...g, id: crypto.randomUUID(), createdAt: new Date().toISOString() };
      rows.push(row);
      return row;
    },
    async endGrant(id, at) {
      const i = rows.findIndex((r) => r.id === id);
      if (i < 0) return;
      if (Date.parse(rows[i].startsAt) >= Date.parse(at)) rows.splice(i, 1);
      else rows[i] = { ...rows[i], expiresAt: at };
    },
  };
}

const GRANT_COLUMNS = "id, user_id, plan_id, reason, granted_by, starts_at, expires_at, created_at";

type DbGrant = {
  id: string;
  user_id: string;
  plan_id: string;
  reason: string | null;
  granted_by: string | null;
  starts_at: string;
  expires_at: string | null;
  created_at: string;
};

const fromDb = (r: DbGrant): GrantRow => ({
  id: r.id,
  userId: r.user_id,
  planId: r.plan_id,
  reason: r.reason,
  grantedBy: r.granted_by,
  startsAt: r.starts_at,
  expiresAt: r.expires_at,
  createdAt: r.created_at,
});

/** Service-role store. Only ever called after `requireAdmin()`. */
export async function createSupabaseGrantStore(): Promise<GrantAdminStore | null> {
  const { getSupabaseServer } = await import("@/lib/supabase/server");
  const db = getSupabaseServer();
  if (!db) return null;
  return {
    async findUserByEmail(email) {
      const { data, error } = await db
        .from("profiles")
        .select("id, email, display_name")
        .ilike("email", email.trim().replace(/[\\%_]/g, (c) => `\\${c}`))
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data ? { id: data.id, email: data.email, displayName: data.display_name } : null;
    },
    async listGrants(userId) {
      const { data, error } = await db
        .from("entitlement_grants")
        .select(GRANT_COLUMNS)
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw new Error(error.message);
      return (data as DbGrant[]).map(fromDb);
    },
    async insertGrant(g) {
      const { data, error } = await db
        .from("entitlement_grants")
        .insert({
          user_id: g.userId,
          plan_id: g.planId,
          reason: g.reason,
          granted_by: g.grantedBy,
          starts_at: g.startsAt,
          expires_at: g.expiresAt,
        })
        .select(GRANT_COLUMNS)
        .single();
      if (error) throw new Error(error.message);
      return fromDb(data as DbGrant);
    },
    async endGrant(id, at) {
      const { data, error } = await db.from("entitlement_grants").select("starts_at").eq("id", id).maybeSingle();
      if (error) throw new Error(error.message);
      if (!data) return;
      // The table requires expires_at > starts_at; a grant that hasn't started
      // is simply withdrawn.
      const res =
        Date.parse(data.starts_at) >= Date.parse(at)
          ? await db.from("entitlement_grants").delete().eq("id", id)
          : await db.from("entitlement_grants").update({ expires_at: at }).eq("id", id);
      if (res.error) throw new Error(res.error.message);
    },
  };
}
