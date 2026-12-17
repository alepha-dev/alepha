import { Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { describe, it } from "vitest";

import { DeployJobs, DeployLimits } from "../src/api/index.ts";

/**
 * Two timeouts bound one deploy, and they only work in one order (error #616,
 * #Q2344, #Q5324):
 *
 *   deploy timer (`DeployLimits.timeoutMs`, capped at `MAX_TIMEOUT_MS` = 30 min)
 *     < job timeout (`deploys.run` = 31 min)
 *
 * A job with no timeout left the sweep on twice the default `runTimeout`,
 * delaying crash detection; keeping `deploys.run` slightly above the largest
 * deploy timer ensures the deploy timer writes a readable failure first while
 * the sweep still catches a crashed process promptly.
 */
describe("deploy timeouts", () => {
  /**
   * An override saved while the ceiling was 60 minutes, which
   * `ParameterProvider` hands back as-is under the current schema.
   */
  class StaleOverrideLimits extends DeployLimits {
    public override readonly limits = {
      get: async () => ({ timeoutMs: 60 * 60 * 1000 }),
    } as unknown as DeployLimits["limits"];
  }

  it("caps the deploy timer at 30 minutes with default concurrency 4", ({
    expect,
  }) => {
    expect(DeployLimits.MAX_TIMEOUT_MS).toBe(30 * 60 * 1000);
    expect(DeployLimits.DEFAULT_TIMEOUT_MS).toBeLessThanOrEqual(
      DeployLimits.MAX_TIMEOUT_MS,
    );
    expect(DeployLimits.DEFAULT_CONCURRENCY).toBe(4);
  });

  it("refuses a timeoutMs override past the ceiling", ({ expect }) => {
    const alepha = Alepha.create();
    const schema = alepha.inject(DeployLimits).limits.schema;

    expect(
      schema.safeParse({ timeoutMs: DeployLimits.MAX_TIMEOUT_MS }).success,
    ).toBe(true);
    expect(
      schema.safeParse({ timeoutMs: DeployLimits.MAX_TIMEOUT_MS + 1 }).success,
    ).toBe(false);
  });

  it("clamps an override saved under a wider ceiling", async ({ expect }) => {
    const alepha = Alepha.create();

    expect(await alepha.inject(StaleOverrideLimits).timeoutMs()).toBe(
      DeployLimits.MAX_TIMEOUT_MS,
    );
  });

  it("declares a job timeout just above the largest deploy timer", ({
    expect,
  }) => {
    const alepha = Alepha.create();
    const jobs = alepha.inject(DeployJobs);
    const timeout = jobs.runDeploy.options.timeout;

    expect(timeout).toBeDefined();
    const ms = alepha
      .inject(DateTimeProvider)
      .duration(timeout!)
      .as("milliseconds");
    expect(ms).toBe(DeployLimits.MAX_TIMEOUT_MS + 60_000);
  });
});
