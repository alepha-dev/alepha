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
   * ⚠️ Sized from a measurement, and 600_000 was no longer one.
   *
   * On 2026-09-07 CI ran 162 tests on 2 workers, reported `147 passed (10.0m)`
   * and `13 did not run`: the suite had grown past the ceiling, so the job
   * went red with nothing broken in it. A global timeout that the healthy
   * suite reaches is not a hang detector, it is a flake.
   *
   * 15 minutes is ~35% over the clean run, and the CI job's own
   * `timeout-minutes: 30` is the real ceiling - the whole job (build plus
   * every app's suite) took 14 minutes that day, of which lore was 10. Raise
   * this and check that budget, not just this line.
   *
   * ⚠️ That arithmetic is from when one `e2e` job ran every app's suite. Since
   * 2026-09-09 this suite has a runner to itself (`e2e-lore`), so the margin
   * is wider than the paragraph above describes, not narrower. It gets wider
   * again the day the job is sharded, because `globalTimeout` bounds a shard.
   */
  globalTimeout: 900_000,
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
