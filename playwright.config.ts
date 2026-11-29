import { defineConfig, devices } from "@playwright/test";

// Another run (a second worktree, CI next to a local run) can take its own port.
const PORT = Number(process.env.E2E_PORT ?? 8799);

export default defineConfig({
  testDir: "e2e",
  // Tests are independent (their dictámenes come from fixtures), but they share one offline server,
  // which runs one verification per client at a time: one worker.
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : [["list"]],
  use: { baseURL: `http://127.0.0.1:${PORT}`, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    // The built app in offline mode (scripted model, fixture INE data): no keys, no network, no .env.
    command: "node dist/composition/main.js",
    url: `http://127.0.0.1:${PORT}/api/health`,
    env: { JOVELLANOS_OFFLINE: "1", PORT: String(PORT), HOST: "127.0.0.1" },
    reuseExistingServer: false,
    timeout: 30_000,
    stdout: "pipe",
    stderr: "pipe",
  },
});
