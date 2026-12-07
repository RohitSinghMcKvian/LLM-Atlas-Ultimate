import { describe, expect, it } from "vitest";
import {
  DEFAULT_PLAN,
  INR_RECURRING_CEILING,
  PLANS,
  displayMonthly,
  formatPrice,
  getPlan,
  planAllowsFeature,
  planAllowsModelTier,
  planAllowsVertical,
  pricingPageEnabled,
  usageMultiple,
  validatePlans,
  yearlySavingPercent,
  type Plan,
} from "./plans";

describe("plan table", () => {
  it("holds every invariant", () => {
    expect(validatePlans()).toEqual([]);
  });

  it("starts with a free default plan", () => {
    expect(DEFAULT_PLAN.id).toBe("free");
    expect(DEFAULT_PLAN.prices.INR.monthly).toBe(0);
  });

  it("keeps every monthly INR charge under the RBI recurring ceiling", () => {
    for (const p of PLANS) expect(p.prices.INR.monthly).toBeLessThanOrEqual(INR_RECURRING_CEILING);
  });

  it("features exactly one featured plan", () => {
    expect(PLANS.filter((p) => p.featured)).toHaveLength(1);
  });
});

describe("validatePlans catches bad edits", () => {
  const clone = (): Plan[] => PLANS.map((p) => structuredClone(p) as Plan);

  it("flags a price above the RBI ceiling", () => {
    const plans = clone();
    plans[3].prices.INR.monthly = 20_000_00;
    expect(validatePlans(plans).join()).toMatch(/RBI/);
  });

  it("flags a higher tier that drops a feature", () => {
    const plans = clone();
    plans[3] = { ...plans[3], features: plans[3].features.filter((f) => f !== "deepResearch") };
    expect(validatePlans(plans).join()).toMatch(/drops feature deepResearch/);
  });

  it("flags a yearly price above twelve months", () => {
    const plans = clone();
    plans[1].prices.USD.yearly = plans[1].prices.USD.monthly * 13;
    expect(validatePlans(plans).join()).toMatch(/yearly USD/);
  });

  it("flags a burst larger than the period allowance", () => {
    const plans = clone();
    plans[2].allowance.burstMicroUsd = plans[2].allowance.periodMicroUsd + 1;
    expect(validatePlans(plans).join()).toMatch(/burst exceeds/);
  });

  it("flags non-increasing prices", () => {
    const plans = clone();
    plans[2].prices.USD.monthly = plans[1].prices.USD.monthly;
    expect(validatePlans(plans).join()).toMatch(/pro: USD price not above starter/);
  });
});

describe("helpers", () => {
  const pro = getPlan("pro")!;
  const free = getPlan("free")!;

  it("looks plans up by id", () => {
    expect(getPlan("nope")).toBeUndefined();
    expect(pro.name).toBe("Pro");
  });

  it("answers entitlement questions", () => {
    expect(planAllowsFeature(pro, "deepResearch")).toBe(true);
    expect(planAllowsFeature(free, "deepResearch")).toBe(false);
    expect(planAllowsVertical(free, "agents")).toBe(false);
    expect(planAllowsModelTier(free, "premium")).toBe(false);
    expect(planAllowsModelTier(pro, "premium")).toBe(true);
  });

  it("reports usage as a multiple of Free", () => {
    expect(usageMultiple(free)).toBe(1);
    expect(usageMultiple(pro)).toBe(16);
  });

  it("computes the yearly saving", () => {
    expect(yearlySavingPercent({ monthly: 100, yearly: 1000 })).toBe(17);
    expect(yearlySavingPercent({ monthly: 0, yearly: 0 })).toBe(0);
  });

  it("formats prices in each currency", () => {
    expect(formatPrice(1_999_00, "INR")).toBe("₹1,999");
    expect(formatPrice(20_00, "USD")).toBe("$20");
    expect(formatPrice(16_67, "USD")).toBe("$16.67");
  });

  it("shows yearly plans as a per-month figure", () => {
    expect(displayMonthly(pro, "USD", "month")).toBe(20_00);
    expect(displayMonthly(pro, "USD", "year")).toBe(17_00);
    expect(displayMonthly(pro, "INR", "year")).toBe(1_667_00);
  });

  it("reads the pricing page switch", () => {
    expect(pricingPageEnabled(undefined)).toBe(false);
    expect(pricingPageEnabled("1")).toBe(true);
    expect(pricingPageEnabled("off")).toBe(false);
  });
});
