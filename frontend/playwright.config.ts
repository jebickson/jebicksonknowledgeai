import { defineConfig, devices } from "@playwright/test";

const browser = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
const port = Number(process.env.PLAYWRIGHT_APP_PORT || 3010);
const fixturePort = Number(process.env.PLAYWRIGHT_AUTH_PORT || 3101);
const origin = `http://127.0.0.1:${port}`;
const fixtureOrigin = `http://127.0.0.1:${fixturePort}`;
export default defineConfig({
  timeout: 60_000,
  testDir: "./tests",
  testMatch: "**/*.spec.ts",
  use: {
    baseURL: origin,
    trace: "retain-on-failure",
    launchOptions: browser ? { executablePath: browser } : undefined,
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["iPhone 13"], defaultBrowserType: "chromium" } },
  ],
  webServer: [{
    command: "node tests/auth-fixture.mjs",
    url: fixtureOrigin + "/health",
    env: { PLAYWRIGHT_AUTH_PORT: String(fixturePort), TEST_FRONTEND_ORIGIN: origin },
    reuseExistingServer: false,
  }, {
    command: `npm run dev -- --hostname 127.0.0.1 --port ${port}`,
    url: origin,
    reuseExistingServer: false,
    env: {
      NEXT_PUBLIC_DEMO_MODE: "true",
      AUTH_ORIGIN: origin,
      JEBI_NEXT_BUILD_DIR: ".next-e2e",
      NEXT_PUBLIC_SUPABASE_URL: fixtureOrigin,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "fixture-public-key",
      NEXT_PUBLIC_API_URL: fixtureOrigin,
    },
    timeout: 120_000,
  }],
});
