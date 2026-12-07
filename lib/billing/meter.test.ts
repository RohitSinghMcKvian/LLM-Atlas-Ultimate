import { beforeEach, describe, expect, it } from "vitest";
import { messagesText, startMeter } from "./meter";
import { resetUsageMemory, spendSince } from "./ledger";
import { MODELS } from "@/lib/catalog/models";

const priced = MODELS.find((m) => m.pricing.inputPerM > 0 && m.pricing.outputPerM > 0)!;

const opts = {
  userId: "u1",
  route: "router/chat",
  vertical: "develop" as const,
  modelId: priced.id,
  byok: false,
  promptText: "hello there, how are you today?",
};

describe("startMeter", () => {
  beforeEach(() => resetUsageMemory());

  it("records reported usage once, however often finish is called", async () => {
    const m = startMeter(opts);
    m.usage({ promptTokens: 1_000, completionTokens: 500 });
    await m.finish();
    await m.finish();
    const once = await spendSince("u1", 0);
    expect(once).toBeGreaterThan(0);
    const m2 = startMeter(opts);
    m2.usage({ promptTokens: 1_000, completionTokens: 500 });
    await m2.finish();
    expect(await spendSince("u1", 0)).toBe(once * 2);
  });

  it("estimates when the provider reports no usage", async () => {
    const m = startMeter(opts);
    m.output("x".repeat(4_000));
    await m.finish();
    expect(await spendSince("u1", 0)).toBeGreaterThan(0);
  });

  it("does nothing for anonymous callers", async () => {
    const m = startMeter({ ...opts, userId: null });
    m.usage({ promptTokens: 1_000, completionTokens: 500 });
    await m.finish();
    expect(await spendSince("u1", 0)).toBe(0);
  });

  it("records BYOK calls without spending the allowance", async () => {
    const m = startMeter({ ...opts, byok: true });
    m.usage({ promptTokens: 1_000, completionTokens: 500 });
    await m.finish();
    expect(await spendSince("u1", 0)).toBe(0);
  });

  it("skips a call that produced nothing and asked nothing", async () => {
    const m = startMeter({ ...opts, promptText: "" });
    await m.finish();
    expect(await spendSince("u1", 0)).toBe(0);
  });
});

describe("messagesText", () => {
  it("flattens string and multi-part content", () => {
    expect(
      messagesText([
        { content: "a" },
        { content: [{ type: "text", text: "b" }, { type: "image_url", image_url: { url: "x" } }] },
        { content: null },
      ]),
    ).toBe("a\nb\n\n");
  });
});
