import { defineConfig, devices } from "@playwright/test";

/**
 * Browser end-to-end suite for the whole app.
 *
 * Runs against a production build (`npm run build` first) served by
 * `next start`, because dev-mode compile times make page timings meaningless.
 * No provider keys and no Supabase are needed: model calls are intercepted with
 * scripted SSE streams (see e2e/fixtures.ts), so the suite is deterministic and
 * free to run in CI.
 *
 *   npm run build && npm run test:e2e
 *
 * Set E2E_BASE_URL to test an already-running deployment instead (for example
 * a preview URL); the local server is then not started.
 * Set PW_CHROMIUM_PATH to use a preinstalled Chromium.
 */
const PORT = Number(process.env.E2E_PORT ?? 3210);
const external = process.env.E2E_BASE_URL;

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: external ?? `http://localhost:${PORT}`,
    trace: "off",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {},
      },
    },
  ],
  webServer: external
    ? undefined
    : {
        command: `npx next start -p ${PORT}`,
        url: `http://localhost:${PORT}`,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        // A hermetic server: no keys, no database, so every run sees the
        // same self-hosted, signed-out app regardless of the developer's env.
        env: {
          NEXT_PUBLIC_SUPABASE_URL: "",
          NEXT_PUBLIC_SUPABASE_ANON_KEY: "",
          SUPABASE_SERVICE_ROLE_KEY: "",
        },
      },
});
