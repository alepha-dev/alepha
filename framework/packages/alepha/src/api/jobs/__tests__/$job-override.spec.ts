import { Alepha, createMiddleware } from "alepha";
import { CronProvider } from "alepha/scheduler";
import { describe, it } from "vitest";

import { $job } from "../index.ts";

/**
 * A job registers its schedule as soon as its class is created, so
 * `override()` changes it from a subclass constructor alone (#Q6268). Its
 * `handler` and `use` are replaced from anywhere before start (#Q6309).
 */
describe("$job override", () => {
  class Jobs {
    ran: string[] = [];

    clean = $job({
      name: "override.clean",
      description: "Cleans.",
      cron: "0 * * * *",
      handler: () => {
        this.ran.push("original");
      },
    });
  }

  class MyJobs extends Jobs {
    constructor() {
      super();
      this.clean.override({
        cron: "30 2 * * *",
        handler: () => {
          this.ran.push("mine");
        },
      });
    }
  }

  const expression = (alepha: Alepha) =>
    alepha
      .inject(CronProvider)
      .getCronJobs()
      .find((it) => it.name === "override.clean")?.expression;

  it("does not change the schedule after registration", ({ expect }) => {
    const alepha = Alepha.create().with(Jobs);
    alepha.inject(Jobs).clean.override({ cron: "30 2 * * *" });

    expect(expression(alepha)).toBe("0 * * * *");
  });

  it("changes the schedule and the handler from a subclass constructor", async ({
    expect,
  }) => {
    const alepha = Alepha.create().with({ provide: Jobs, use: MyJobs });
    alepha.with(Jobs);
    expect(expression(alepha)).toBe("30 2 * * *");

    await alepha.start();
    await alepha.inject(Jobs).clean.trigger();
    expect(alepha.inject(Jobs).ran).toEqual(["mine"]);
    await alepha.stop();
  });

  it("replaces handler and use after registration", async ({ expect }) => {
    class Marked extends Jobs {
      mark = createMiddleware({
        name: "mark",
        handler:
          ({ next }) =>
          (...args) => {
            this.ran.push("mark");
            return next(...args);
          },
      });
    }
    const alepha = Alepha.create().with(Marked);
    const jobs = alepha.inject(Marked);
    jobs.clean.override({
      use: [jobs.mark],
      handler: () => {
        jobs.ran.push("mine");
      },
    });

    await alepha.start();
    await jobs.clean.trigger();
    expect(jobs.ran).toEqual(["mark", "mine"]);
    await alepha.stop();
  });
});
