import { Alepha, createMiddleware, PipelineHandler } from "alepha";
import { describe, it } from "vitest";

import { $pipeline } from "../primitives/$pipeline.ts";

/**
 * `override()` changes what a pipeline runs, not only what it reports
 * (#Q6309): a middleware listed in `middlewares` always runs.
 */
describe("$pipeline override", () => {
  class App {
    order: string[] = [];

    mark = (label: string) =>
      createMiddleware({
        name: label,
        handler:
          ({ next }) =>
          (...args) => {
            this.order.push(label);
            return next(...args);
          },
      });

    greet = $pipeline({
      use: [this.mark("first")],
      handler: (name: string) => `hello ${name}`,
    });
  }

  class Marks extends App {
    second = this.mark("second");
    outer = this.mark("outer");
  }

  it("runs the new use, and drops the one it replaces", async ({ expect }) => {
    const app = Alepha.create().inject(Marks);
    app.greet.override({ use: [app.second] });

    expect(await app.greet("Ada")).toBe("hello Ada");
    expect(app.order).toEqual(["second"]);
    expect(app.greet.middlewares.map((it) => it.name)).toEqual(["second"]);
  });

  it("runs the new handler behind the same use, after a first run too", async ({
    expect,
  }) => {
    const app = Alepha.create().inject(Marks);
    expect(await app.greet("Ada")).toBe("hello Ada");
    app.greet.override({ handler: (name: string) => `bye ${name}` });

    expect(await app.greet("Ada")).toBe("bye Ada");
    expect(app.order).toEqual(["first", "first"]);
  });

  it("keeps the middlewares added from outside, still outermost", async ({
    expect,
  }) => {
    const app = Alepha.create().inject(Marks);
    const handler: PipelineHandler = app.greet.handler;
    handler.use(app.outer);
    app.greet.override({ use: [app.second] });

    expect(app.greet.handler).toBe(handler);
    expect(handler.metadata.map((it) => it.name)).toEqual(["outer", "second"]);
    await app.greet("Ada");
    expect(app.order).toEqual(["outer", "second"]);
  });
});
