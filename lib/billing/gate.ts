import { resolveServableCandidates, type UserKeys } from "@/lib/router";
import { checkAllowance, planLimitResponse, plansEnforced } from "./entitle";

/**
 * The plan check every metered route runs before calling a model.
 *
 * Works out, per model, whether the call would run on the operator's keys or
 * the user's own (only the former spends an allowance), and returns the 402
 * when a signed-in user's allowance is spent and at least one of the calls is
 * operator-funded. Anonymous callers are the sign-in gate's concern, not this.
 */
export interface PlanGate {
  /** The 402 to return, or null to go ahead. */
  blocked: Response | null;
  /** Whether a model's call would be on the operator's keys. */
  operatorFunded(modelId: string): boolean;
}

export async function operatorFundedModels(
  modelIds: readonly string[],
  userKeys: UserKeys,
): Promise<Set<string>> {
  const funded = new Set<string>();
  await Promise.all(
    [...new Set(modelIds)].map(async (id) => {
      try {
        const candidates = await resolveServableCandidates(id, userKeys);
        if (candidates[0]?.runtime.credential === "operator") funded.add(id);
      } catch {
        // Unroutable: the call itself will fail with the proper error, and a
        // call that never runs costs nothing.
      }
    }),
  );
  return funded;
}

export async function planGate(
  userId: string | null | undefined,
  modelIds: readonly string[],
  userKeys: UserKeys,
  deps: {
    enforced?: boolean;
    funded?: (ids: readonly string[], keys: UserKeys) => Promise<Set<string>>;
    check?: typeof checkAllowance;
  } = {},
): Promise<PlanGate> {
  // No account, nothing to meter: skip the routing work entirely.
  if (!userId) return { blocked: null, operatorFunded: () => false };
  const funded = await (deps.funded ?? operatorFundedModels)(modelIds, userKeys);
  const gate: PlanGate = { blocked: null, operatorFunded: (id) => funded.has(id) };
  const enforced = deps.enforced ?? plansEnforced();
  if (!enforced || funded.size === 0) return gate;
  // A billing-store outage must not take the product down; rate limits still apply.
  const check = await (deps.check ?? checkAllowance)(userId).catch(() => null);
  if (check && !check.ok) gate.blocked = planLimitResponse(check);
  return gate;
}
