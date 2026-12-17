import {
  Alepha,
  RuntimeRulesProvider,
  RuntimeViolationRecorder,
  z,
} from "alepha";
import { $repository, ormRulesOptions } from "alepha/orm";
import { describe, it } from "vitest";

import { $job, AlephaApiJobs, jobExecutionEntity } from "../index.ts";

/**
 * A `$job` says where it breaks a runtime rule on purpose (#Q5339): its
 * `rules` apply to each of its runs, a unit of its own, and to no other job.
 */
describe("$job rules", () => {
  class App {
    executions = $repository(jobExecutionEntity);

    // One read per item, by design, and said so.
    allowed = $job({
      name: "rules.allowed",
      description: "Reads one row per item, five at most.",
      schema: z.object({ v: z.integer() }),
      rules: {
        "db.repeated-query": {
          limit: 10,
          reason: "spec: one read per item, five at most",
        },
      },
      handler: async () => {
        for (let i = 0; i < 5; i++) {
          await this.executions.count({ id: { isNotNull: true } });
        }
      },
    });

    // The same loop, with no override.
    plain = $job({
      name: "rules.plain",
      description: "Reads one row per item, with no override.",
      schema: z.object({ v: z.integer() }),
      handler: async () => {
        for (let i = 0; i < 5; i++) {
          await this.executions.count({ id: { isNotNull: true } });
        }
      },
    });
  }

  const boot = async () => {
    const alepha = Alepha.create({
      env: { DATABASE_URL: "sqlite://:memory:" },
    }).with(AlephaApiJobs);
    const violations = alepha.inject(RuntimeViolationRecorder);
    alepha.inject(RuntimeRulesProvider).options.coldStart = false;
    alepha.store.mut(ormRulesOptions, (current) => ({
      ...current,
      "db.repeated-query": { ...current["db.repeated-query"], limit: 3 },
    }));
    const app = alepha.with(App).inject(App);
    await alepha.start();
    return { alepha, app, violations };
  };

  it("silences db.repeated-query for the job that declares it, and for no other", async ({
    expect,
  }) => {
    const { alepha, app, violations } = await boot();

    await app.allowed.push({ v: 1 }, { inline: true });
    violations.expectNone("db.repeated-query");

    await app.plain.push({ v: 1 }, { inline: true });
    expect(violations.expectOne("db.repeated-query")).toMatchObject({
      route: "rules.plain",
      measured: 5,
    });
    await alepha.stop();
  });

  it("refuses an override without a reason", async ({ expect }) => {
    class Bad {
      job = $job({
        name: "rules.bad",
        description: "Overrides a rule without saying why.",
        schema: z.object({ v: z.integer() }),
        rules: {
          "db.repeated-query": { enabled: false } as never,
        },
        handler: async () => {},
      });
    }
    const alepha = Alepha.create({
      env: { DATABASE_URL: "sqlite://:memory:" },
    }).with(AlephaApiJobs);
    await expect(async () => {
      alepha.with(Bad);
      await alepha.start();
    }).rejects.toThrow("has no reason");
    await alepha.stop().catch(() => undefined);
  });
});
