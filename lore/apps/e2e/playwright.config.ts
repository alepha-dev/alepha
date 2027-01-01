import { defineConfig, devices } from "@playwright/test";

/*
 * Each worker's port comes from `e2eWorkerPort` (`framework/scripts/playwright.port.ts`),
 * called by `web/_fixtures.ts`: the 4300-4999 band reserved for e2e, disjoint
 * from every dev port, a slot derived from the checkout so two worktrees never
 * share a server, bind-tested before use. `E2E_PORT` overrides.
 */

export default defineConfig({
  testDir: "./web",
  // Safe because `_fixtures.ts` boots one Lore instance per worker, registers
  // that worker's admin, and hands each spec its own `baseURL`.
  fullyParallel: true,
  timeout: 60_000,
  /**
   * A hang detector for the WHOLE suite, never a budget: a limit the healthy
   * suite reaches turns a run red with nothing broken in it.
   *
   * Two runs take the suite whole: `yarn v` on a machine, and Nightly's
   * `lore-measure` (#Q6823). The 340 tests are about 20 minutes of work on a
   * CI runner (seven shards of 170 s in Verify), and a loaded machine had 260
   * of them done at the 15 minutes this used to be. A shard of Verify is
   * bounded by its own step's `timeout-minutes`, far below this.
   */
  globalTimeout: 2_700_000,
  // Email verification is delivered by a fire-and-forget background job
  // (DirectJobDispatcher defers the send), so `registerAndVerify` races the
  // deferred file write. Under CI load that write occasionally slips past the
  // poll window — retry the failed test rather than red the whole run. Local
  // runs keep 0 retries for fast, honest feedback.
  retries: process.env.CI ? 2 : 0,
  outputDir: ".playwright/results",
  reporter: [["html", { outputFolder: ".playwright/report", open: "never" }]],
  use: {
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
