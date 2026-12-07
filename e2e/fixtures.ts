import { test as base, expect, type Page } from "@playwright/test";

/**
 * Shared fixtures.
 *
 * `pageErrors` collects uncaught exceptions and console errors for the test's
 * page; `expectNoErrors()` fails the test if any appeared. A page that renders
 * but throws in an effect is a broken page, and only the browser sees it.
 */

/** Console noise that is not an app defect. */
const IGNORED = [
  /Failed to load resource: the server responded with a status of 4\d\d/,
  /favicon/i,
  /Download the React DevTools/,
];

export const test = base.extend<{ pageErrors: string[] }>({
  pageErrors: async ({ page }, provide) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    page.on("console", (m) => {
      if (m.type() !== "error") return;
      const text = m.text();
      if (IGNORED.some((r) => r.test(text))) return;
      errors.push(`console: ${text}`);
    });
    await provide(errors);
  },
});

export { expect };

export function expectNoErrors(errors: string[]) {
  expect(errors, errors.join("\n")).toEqual([]);
}

/** One SSE frame in the router's wire format. */
const frame = (e: unknown) => `data: ${JSON.stringify(e)}\n\n`;

/**
 * Answer every `/api/v1/router/chat` call with a scripted stream, so chat-style
 * surfaces can be exercised end to end with no provider key.
 */
export async function mockChatStream(page: Page, text: string) {
  await page.route("**/api/v1/router/chat", async (route) => {
    const words = text.split(/(\s+)/);
    const body =
      frame({ type: "meta", provider: "e2e" }) +
      words.map((w) => frame({ type: "delta", text: w })).join("") +
      frame({ type: "usage", promptTokens: 12, completionTokens: words.length, totalTokens: 12 + words.length }) +
      frame({ type: "done", finishReason: "stop" });
    await route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" },
      body,
    });
  });
}
