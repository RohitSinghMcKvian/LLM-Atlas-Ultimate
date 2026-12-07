import { test, expect, expectNoErrors } from "./fixtures";

/**
 * Every page in the app renders, answers 200 and throws nothing in the browser.
 * The cheapest test that catches the most breakage: a bad import, a server
 * component that throws, a hydration error, an effect that crashes.
 */
const PAGES: { path: string; heading?: RegExp }[] = [
  { path: "/", heading: /LLM universe/i },
  { path: "/leaderboard", heading: /Leaderboard/ },
  { path: "/news", heading: /News/ },
  { path: "/docs", heading: /Docs/ },
  { path: "/learn", heading: /Learn/ },
  { path: "/cost", heading: /Cost/ },
  { path: "/router", heading: /Router/ },
  { path: "/hub" },
  { path: "/compare", heading: /Compare/ },
  { path: "/playground", heading: /Playground/ },
  { path: "/bench", heading: /Bench/ },
  { path: "/prompt", heading: /Prompt/ },
  { path: "/vault", heading: /Vault/ },
  { path: "/datasets", heading: /Datasets/ },
  { path: "/notebooks", heading: /Notebooks/ },
  { path: "/login" },
  { path: "/register" },
  { path: "/chat" },
  { path: "/code" },
  { path: "/flow" },
];

for (const { path, heading } of PAGES) {
  test(`${path} renders without errors`, async ({ page, pageErrors }) => {
    const res = await page.goto(path);
    expect(res?.status()).toBe(200);
    if (heading) await expect(page.getByRole("heading", { level: 1 }).first()).toHaveText(heading);
    // Let effects and lazy chunks run before judging the console. Bounded,
    // because some pages never go network-idle by design: /code boots a
    // WebContainer that holds a connection to stackblitz.com open.
    await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => undefined);
    expectNoErrors(pageErrors);
  });
}

test("/admin does not exist on a deployment without accounts", async ({ page }) => {
  await page.goto("/admin");
  await expect(page).not.toHaveURL(/\/admin/);
});

test("/pricing is off unless the deployment sells plans", async ({ page }) => {
  const res = await page.goto("/pricing");
  expect(res?.status()).toBe(404);
});
