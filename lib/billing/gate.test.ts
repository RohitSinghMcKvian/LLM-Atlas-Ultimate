import { describe, expect, it, vi } from "vitest";
import { planGate } from "./gate";
import type { AllowanceCheck } from "./entitle";

const allowance = {
  planId: "free",
  planName: "Free",
  periodSpent: 600_000,
  periodLimit: 500_000,
  periodResetsAt: Date.now() + 86_400_000,
  burstSpent: 0,
  burstLimit: 100_000,
  burstWindowHours: 5,
};
const over: AllowanceCheck = { ok: false, allowance, limit: "period", resetsAt: allowance.periodResetsAt };
const under: AllowanceCheck = { ok: true, allowance: { ...allowance, periodSpent: 0 } };
const fundedAll = async (ids: readonly string[]) => new Set(ids);
const fundedNone = async () => new Set<string>();

describe("planGate", () => {
  it("does no routing work for anonymous callers", async () => {
    const funded = vi.fn(fundedAll);
    const g = await planGate(null, ["m"], {}, { enforced: true, funded });
    expect(g.blocked).toBeNull();
    expect(g.operatorFunded("m")).toBe(false);
    expect(funded).not.toHaveBeenCalled();
  });

  it("reports funding but never blocks when enforcement is off", async () => {
    const check = vi.fn(async () => over);
    const g = await planGate("u1", ["m"], {}, { enforced: false, funded: fundedAll, check });
    expect(g.blocked).toBeNull();
    expect(g.operatorFunded("m")).toBe(true);
    expect(check).not.toHaveBeenCalled();
  });

  it("returns the 402 when an operator-funded call is over the allowance", async () => {
    const g = await planGate("u1", ["m"], {}, { enforced: true, funded: fundedAll, check: async () => over });
    expect(g.blocked?.status).toBe(402);
  });

  it("lets an all-BYOK request through even when over", async () => {
    const check = vi.fn(async () => over);
    const g = await planGate("u1", ["m"], {}, { enforced: true, funded: fundedNone, check });
    expect(g.blocked).toBeNull();
    expect(check).not.toHaveBeenCalled();
  });

  it("goes ahead under the allowance", async () => {
    const g = await planGate("u1", ["m"], {}, { enforced: true, funded: fundedAll, check: async () => under });
    expect(g.blocked).toBeNull();
  });

  it("fails open when the allowance check throws", async () => {
    const g = await planGate("u1", ["m"], {}, {
      enforced: true,
      funded: fundedAll,
      check: async () => {
        throw new Error("store down");
      },
    });
    expect(g.blocked).toBeNull();
  });
});
