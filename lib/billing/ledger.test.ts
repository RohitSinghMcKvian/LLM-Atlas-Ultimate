import { beforeEach, describe, expect, it } from "vitest";
import { newIdempotencyKey, recordUsage, resetUsageMemory, spendSince, type UsageEvent } from "./ledger";
import { costMicroUsd, estimateTokens, formatMicroUsd } from "./cost";
import { getModelById } from "@/lib/catalog";
import { MODELS } from "@/lib/catalog/models";

// No Supabase env in tests, so the in-process tier is what runs.
const base = (over: Partial<UsageEvent> = {}): UsageEvent => ({
  userId: "u1",
  route: "router/chat",
  vertical: "develop",
  inputTokens: 100,
  outputTokens: 50,
  costMicroUsd: 1_000,
  byok: false,
  idempotencyKey: newIdempotencyKey(),
  at: 1_000_000,
  ...over,
});

describe("usage ledger (memory tier)", () => {
  beforeEach(() => resetUsageMemory());

  it("sums a user's spend since a point in time", async () => {
    await recordUsage(base({ at: 500 }));
    await recordUsage(base({ at: 2_000, costMicroUsd: 2_500 }));
    await recordUsage(base({ at: 3_000, userId: "u2", costMicroUsd: 9_999 }));
    expect(await spendSince("u1", 0)).toBe(3_500);
    expect(await spendSince("u1", 1_000)).toBe(2_500);
    expect(await spendSince("u2", 0)).toBe(9_999);
  });

  it("records a repeated idempotency key once", async () => {
    const key = "same";
    expect(await recordUsage(base({ idempotencyKey: key }))).toBe("memory");
    await recordUsage(base({ idempotencyKey: key }));
    expect(await spendSince("u1", 0)).toBe(1_000);
  });

  it("never charges BYOK calls against the allowance", async () => {
    await recordUsage(base({ byok: true, costMicroUsd: 50_000 }));
    expect(await spendSince("u1", 0)).toBe(0);
  });

  it("skips rows without a user or key, and clamps bad numbers", async () => {
    expect(await recordUsage(base({ userId: "" }))).toBe("skipped");
    expect(await recordUsage(base({ idempotencyKey: "" }))).toBe("skipped");
    await recordUsage(base({ costMicroUsd: -5 }));
    await recordUsage(base({ costMicroUsd: Number.NaN }));
    expect(await spendSince("u1", 0)).toBe(0);
  });

  it("makes unique keys", () => {
    expect(newIdempotencyKey("chat")).toMatch(/^chat_/);
    expect(newIdempotencyKey()).not.toBe(newIdempotencyKey());
  });
});

describe("cost", () => {
  const priced = MODELS.find((m) => m.pricing.inputPerM > 0 && m.pricing.outputPerM > 0)!;

  it("prices tokens at the catalog rate in whole micro-dollars", () => {
    const m = getModelById(priced.id)!;
    const expected = Math.ceil(
      ((1_000_000 / 1e6) * m.pricing.inputPerM + (500_000 / 1e6) * m.pricing.outputPerM) * 1e6,
    );
    expect(costMicroUsd({ modelId: priced.id, promptTokens: 1_000_000, completionTokens: 500_000 })).toBe(expected);
  });

  it("rounds any non-zero cost up to at least one micro-dollar", () => {
    expect(costMicroUsd({ modelId: priced.id, promptTokens: 1 })).toBeGreaterThanOrEqual(1);
  });

  it("is zero for unknown models or no tokens", () => {
    expect(costMicroUsd({ modelId: "not-a-model", promptTokens: 1000 })).toBe(0);
    expect(costMicroUsd({ modelId: priced.id })).toBe(0);
  });

  it("estimates tokens from text", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("abcde")).toBe(2);
  });

  it("formats micro-dollars", () => {
    expect(formatMicroUsd(0)).toBe("$0");
    expect(formatMicroUsd(4_200)).toBe("$0.0042");
    expect(formatMicroUsd(1_250_000)).toBe("$1.25");
  });
});
