import { defineConfig, devices } from "@playwright/test";

const desktop = /(?:workbench|player|offline)\.spec\.ts/;

export default defineConfig({
  testDir: ".",
  timeout: 45_000,
  expect: { timeout: 10_000 },
  workers: 3,
  forbidOnly: Boolean(process.env.CI),
  outputDir: "../node_modules/.cache/playwright-results",
  use: { locale: "en-US", trace: "retain-on-failure" },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] }, testMatch: desktop },
    { name: "firefox", use: { ...devices["Desktop Firefox"] }, testMatch: desktop },
    { name: "webkit", use: { ...devices["Desktop Safari"] }, testMatch: desktop },
    { name: "chromium-touch", use: { ...devices["Pixel 7"] }, testMatch: "touch.spec.ts" },
    { name: "webkit-touch", use: { ...devices["iPhone SE"] }, testMatch: "touch.spec.ts" },
  ],
});
