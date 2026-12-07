import { beforeEach, describe, expect, it } from "vitest";
import { accessNoticeFrom, isAccessCode, reportAccessError, useAccessNotice } from "./access-notice";

const planBody = {
  error: "You've used this period's allowance.",
  code: "plan_limit",
  limit: "period",
  plan: "free",
  resetsAt: "2027-01-01T00:00:00.000Z",
  upgradePlan: "starter",
  upgradeUrl: "/pricing",
};

describe("accessNoticeFrom", () => {
  it("reads a plan limit", () => {
    expect(accessNoticeFrom(402, planBody)).toEqual({
      kind: "plan_limit",
      message: planBody.error,
      limit: "period",
      plan: "free",
      resetsAt: planBody.resetsAt,
      upgradePlan: "starter",
      upgradeUrl: "/pricing",
    });
  });

  it("keeps the upgrade link on this site", () => {
    expect(accessNoticeFrom(402, { ...planBody, upgradeUrl: "https://evil.example" })).toMatchObject({ upgradeUrl: "/pricing" });
    expect(accessNoticeFrom(402, { ...planBody, upgradeUrl: "//evil.example" })).toMatchObject({ upgradeUrl: "/pricing" });
  });

  it("reads a sign-in wall", () => {
    expect(accessNoticeFrom(401, { error: "Sign in", code: "auth_required" })).toEqual({ kind: "auth_required", message: "Sign in" });
  });

  it("ignores every other error, including a key_required 402", () => {
    expect(accessNoticeFrom(402, { error: "x", code: "key_required" })).toBeNull();
    expect(accessNoticeFrom(429, { code: "plan_limit" })).toBeNull();
    expect(accessNoticeFrom(500, null)).toBeNull();
  });
});

describe("reportAccessError", () => {
  beforeEach(() => useAccessNotice.getState().clear());

  it("opens the notice only for account-level errors", () => {
    expect(reportAccessError(402, { code: "key_required" })).toBe(false);
    expect(useAccessNotice.getState().notice).toBeNull();
    expect(reportAccessError(402, planBody)).toBe(true);
    expect(useAccessNotice.getState().notice?.kind).toBe("plan_limit");
  });

  it("classifies codes", () => {
    expect(isAccessCode("plan_limit")).toBe(true);
    expect(isAccessCode("auth_required")).toBe(true);
    expect(isAccessCode("key_required")).toBe(false);
    expect(isAccessCode(undefined)).toBe(false);
  });
});
