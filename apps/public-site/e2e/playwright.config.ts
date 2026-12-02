import { defineConfig } from "@playwright/test";

// Not part of `pnpm check`. Run with:
//   pnpm exec playwright test -c apps/public-site/e2e/playwright.config.ts --trace off
// Screenshots go to PUBLIC_SITE_SHOTS_DIR when it is set.
export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  forbidOnly: true,
  retries: 0,
  workers: 1,
  timeout: 60_000,
});
