import { describe, expect, it } from "vitest";
import { compactInRun, MAX_ITERATIONS } from "./agent";
import type { ChatMessage } from "@/lib/router";

describe("compactInRun", () => {
  const big = "x".repeat(40_000);
  const history: ChatMessage[] = [{ role: "user", content: "do the thing" }];
  for (let i = 0; i < 12; i++) {
    history.push({
      role: "assistant",
      content: "",
      tool_calls: [{ id: `c${i}`, type: "function", function: { name: "read_file", arguments: "{}" } }],
    });
    history.push({ role: "tool", tool_call_id: `c${i}`, name: "read_file", content: big });
  }

  it("does nothing under budget", () => {
    expect(compactInRun(history, 10_000_000)).toBeNull();
  });

  it("shrinks consumed tool output, keeps recent turns and pairing", () => {
    const r = compactInRun(history, 128_000)!;
    expect(r).not.toBeNull();
    expect(r.afterTokens).toBeLessThan(r.beforeTokens);
    expect(r.history).toHaveLength(history.length);
    expect(r.history.at(-1)!.content).toBe(big);
    expect(String(r.history[2].content)).toMatch(/compacted: read_file output/);
  });

  it("raises the turn budget well past the old 12", () => {
    expect(MAX_ITERATIONS).toBeGreaterThanOrEqual(40);
  });
});
