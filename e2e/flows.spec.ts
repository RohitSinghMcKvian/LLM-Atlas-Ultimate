import { test, expect, expectNoErrors, mockChatStream } from "./fixtures";

/** The core journeys a user takes, with model calls scripted. */

test("leaderboard search narrows the model list", async ({ page, pageErrors }) => {
  await page.goto("/leaderboard");
  const compareButtons = page.getByRole("button", { name: "Add to compare" });
  await expect(compareButtons.first()).toBeVisible();
  const before = await compareButtons.count();
  await page.getByPlaceholder("Search models…").fill("llama");
  await expect.poll(() => compareButtons.count()).toBeLessThan(before);
  expect(await compareButtons.count()).toBeGreaterThan(0);
  await page.getByPlaceholder("Search models…").fill("zzzz-no-such-model");
  await expect.poll(() => compareButtons.count()).toBe(0);
  expectNoErrors(pageErrors);
});

test("learn: search finds a lesson and opens it", async ({ page, pageErrors }) => {
  await page.goto("/learn");
  await page.getByLabel("Search lessons").fill("token");
  await page.getByRole("button", { name: /What is a token\?/ }).first().click();
  await expect(page.getByText(/token/i).first()).toBeVisible();
  expectNoErrors(pageErrors);
});

test("chat: a message streams back an answer", async ({ page, pageErrors }) => {
  await mockChatStream(page, "Hello from the scripted model. Tokens are pieces of text.");
  await page.goto("/chat");
  const box = page.getByPlaceholder(/Message Atlas/);
  await box.fill("What is a token?");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("What is a token?").first()).toBeVisible();
  await expect(page.getByText(/Tokens are pieces of text\./)).toBeVisible({ timeout: 20_000 });
  expectNoErrors(pageErrors);
});

test("cost: the calculator renders model rows", async ({ page, pageErrors }) => {
  await page.goto("/cost");
  await expect(page.getByRole("button", { name: "Remove" }).first()).toBeVisible();
  expectNoErrors(pageErrors);
});

test("command palette opens from the top bar", async ({ page, pageErrors }) => {
  await page.goto("/leaderboard");
  await page.getByRole("button", { name: /Search or jump to/ }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  expectNoErrors(pageErrors);
});

test("landing page links into the workspace", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Open the Workspace" }).first().click();
  await expect(page).toHaveURL(/\/chat/);
});

test("chat: a spent plan allowance opens the upgrade dialog", async ({ page, pageErrors }) => {
  await page.route("**/api/v1/router/chat", (route) =>
    route.fulfill({
      status: 402,
      contentType: "application/json",
      body: JSON.stringify({
        error: "You've used this period's allowance on the Free plan.",
        code: "plan_limit",
        limit: "period",
        plan: "free",
        resetsAt: "2027-01-01T00:00:00.000Z",
        upgradePlan: "starter",
        upgradeUrl: "/pricing",
      }),
    }),
  );
  await page.goto("/chat");
  await page.getByPlaceholder(/Message Atlas/).fill("Hello");
  await page.getByRole("button", { name: "Send message" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Free allowance used up")).toBeVisible({ timeout: 20_000 });
  // The key dialog must not open on top of it.
  await expect(page.getByText(/^Connect your .* key$/)).toBeHidden();
  await dialog.getByRole("button", { name: /Use my own key/ }).click();
  await expect(page.getByText(/^Connect your .* key$/)).toBeVisible();
  expectNoErrors(pageErrors);
});
