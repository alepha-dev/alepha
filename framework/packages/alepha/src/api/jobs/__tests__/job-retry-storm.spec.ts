import { Alepha, AlephaError, RuntimeViolationRecorder, z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { describe, it } from "vitest";

import { $job, AlephaApiJobs, jobRulesOptions } from "../index.ts";

describe("job.retry-storm runtime rule (#Q5381)", () => {
  it("flags executions retrying past limit or succeeding only after > limit attempts, and honors $job.rules opt-out", async ({
    expect,
  }) => {
    let healthyRan = false;
    let flakyAttempts = 0;
    let exemptAttempts = 0;

    class App {
      flaky = $job({
        name: "billing.charge",
        description: "Fails twice before succeeding on attempt 3.",
        schema: z.object({ id: z.integer() }),
        retry: { retries: 4, backoff: { initial: [10, "milliseconds"] } },
        handler: async () => {
          flakyAttempts += 1;
          if (flakyAttempts < 3) {
            throw new AlephaError("transient gateway error");
          }
        },
      });

      exempt = $job({
        name: "billing.exempt",
        description: "Expected retries with opt-out.",
        schema: z.object({ id: z.integer() }),
        retry: { retries: 4, backoff: { initial: [10, "milliseconds"] } },
        rules: {
          "job.retry-storm": {
            enabled: false,
            reason: "upstream requires polling retries",
          },
        },
        handler: async () => {
          exemptAttempts += 1;
          if (exemptAttempts < 3) {
            throw new AlephaError("transient gateway error");
          }
        },
      });

      healthy = $job({
        name: "billing.healthy",
        description: "Succeeds on first attempt.",
        schema: z.object({ id: z.integer() }),
        retry: { retries: 3, backoff: { initial: [10, "milliseconds"] } },
        handler: async () => {
          healthyRan = true;
        },
      });
    }

    const alepha = Alepha.create({
      env: { DATABASE_URL: "sqlite://:memory:" },
    })
      .with(AlephaApiJobs)
      .with(App);

    alepha.store.mut(jobRulesOptions, (current) => ({
      ...current,
      "job.retry-storm": {
        ...current["job.retry-storm"],
        limit: 2,
        windowLimit: 50,
      },
    }));

    const app = alepha.inject(App);
    const dt = alepha.inject(DateTimeProvider);
    const recorder = alepha.inject(RuntimeViolationRecorder);

    await alepha.start();
    try {
      // Healthy job: zero violations
      await app.healthy.push({ id: 1 });
      await expect.poll(() => healthyRan).toBe(true);
      recorder.expectNone("job.retry-storm");

      // Flaky job: fails attempt 1 -> schedules attempt 2 (<= 2),
      // fails attempt 2 -> schedules attempt 3 (> 2 -> retrying violation),
      // succeeds on attempt 3 (> 2 -> recovered violation).
      await app.flaky.push({ id: 42 });
      for (let i = 0; i < 6 && flakyAttempts < 3; i++) {
        await dt.travel(5, "seconds");
        await new Promise((r) => setTimeout(r, 15));
      }
      await expect.poll(() => flakyAttempts).toBe(3);

      const found = recorder.of("job.retry-storm");
      expect(found.length).toBeGreaterThanOrEqual(1);
      expect(found.some((v) => v.context.target === "billing.charge")).toBe(
        true,
      );
      expect(found.some((v) => v.measured === 3 && v.limit === 2)).toBe(true);

      // Exempt job: zero violations despite identical retries
      recorder.clear();
      await app.exempt.push({ id: 99 });
      for (let i = 0; i < 6 && exemptAttempts < 3; i++) {
        await dt.travel(5, "seconds");
        await new Promise((r) => setTimeout(r, 15));
      }
      await expect.poll(() => exemptAttempts).toBe(3);
      recorder.expectNone("job.retry-storm");
    } finally {
      await alepha.stop();
    }
  });

  it("flags rolling retry burst across executions when retries exceed windowLimit", async ({
    expect,
  }) => {
    class App {
      burst = $job({
        name: "webhooks.deliver",
        description: "Fails once per execution.",
        schema: z.object({ n: z.integer() }),
        retry: { retries: 1, backoff: { initial: [60, "seconds"] } },
        handler: async () => {
          throw new AlephaError("503 upstream");
        },
      });
    }

    const alepha = Alepha.create({
      env: { DATABASE_URL: "sqlite://:memory:" },
    })
      .with(AlephaApiJobs)
      .with(App);

    alepha.store.mut(jobRulesOptions, (current) => ({
      ...current,
      "job.retry-storm": {
        enabled: true,
        limit: 5,
        windowMs: 60_000,
        windowLimit: 3,
      },
    }));

    const app = alepha.inject(App);
    const recorder = alepha.inject(RuntimeViolationRecorder);

    await alepha.start();
    try {
      for (let n = 1; n <= 4; n++) {
        await app.burst.push({ n });
      }
      await expect.poll(() => recorder.of("job.retry-storm").length).toBe(1);

      const violation = recorder.expectOne("job.retry-storm");
      expect(violation).toMatchObject({
        rule: "job.retry-storm",
        route: "webhooks.deliver",
        measured: 4,
        limit: 3,
        unit: "retries",
        context: {
          target: "webhooks.deliver",
          phase: "burst",
        },
      });
    } finally {
      await alepha.stop();
    }
  });

  it("keeps burst windowLimit independent from per-execution attempt limit overrides", async ({
    expect,
  }) => {
    class BurstWithAttemptOverride {
      job = $job({
        name: "webhooks.custom-attempts",
        description: "Test custom per-execution attempt limit override.",
        schema: z.object({ n: z.integer() }),
        retry: { retries: 1, backoff: { initial: 1 } },
        rules: {
          "job.retry-storm": {
            limit: 20,
            reason: "allow up to 20 per-execution attempts",
          },
        },
        handler: async () => {
          throw new Error("transient");
        },
      });
    }

    const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } });
    alepha.with(AlephaApiJobs);
    const app = alepha.inject(BurstWithAttemptOverride);
    const recorder = alepha.inject(RuntimeViolationRecorder);
    alepha.store.mut(jobRulesOptions, (rules) => ({
      ...rules,
      "job.retry-storm": {
        ...rules["job.retry-storm"],
        windowLimit: 3,
        windowMs: 60_000,
      },
    }));

    await alepha.start();
    try {
      for (let n = 1; n <= 4; n++) {
        await app.job.push({ n });
      }
      await expect.poll(() => recorder.of("job.retry-storm").length).toBe(1);

      const violation = recorder.expectOne("job.retry-storm");
      expect(violation).toMatchObject({
        rule: "job.retry-storm",
        route: "webhooks.custom-attempts",
        measured: 4,
        limit: 3,
        unit: "retries",
        context: {
          target: "webhooks.custom-attempts",
          phase: "burst",
        },
      });
    } finally {
      await alepha.stop();
    }
  });
});
