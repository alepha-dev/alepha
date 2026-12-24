import { Alepha, createMiddleware, z } from "alepha";
import { describe, it } from "vitest";

import { $action, ServerProvider } from "../index.ts";

/**
 * An action creates its route as soon as its class is created, so
 * `override()` changes it from a subclass constructor alone, and never its
 * `handler` nor its `use` (#Q6268).
 */
describe("$action override", () => {
  class Api {
    ran: string[] = [];

    hello = $action({
      method: "GET",
      path: "/hello",
      schema: { response: z.text() },
      handler: () => "original",
    });
  }

  class MyApi extends Api {
    constructor() {
      super();
      this.hello.override({
        path: "/bonjour",
        handler: () => "mine",
        use: [
          createMiddleware({
            name: "mine",
            handler:
              ({ next }) =>
              (...args) => {
                this.ran.push("mine");
                return next(...args);
              },
          }),
        ],
      });
    }
  }

  const get = async (alepha: Alepha, path: string) => {
    const res = await fetch(
      `${alepha.inject(ServerProvider).hostname}/api${path}`,
    );
    return res.ok ? await res.text() : res.status;
  };

  it("does not move the route after registration", async ({ expect }) => {
    const alepha = Alepha.create({ env: { SERVER_PORT: 0 } }).with(Api);
    alepha.inject(Api).hello.override({ path: "/bonjour" });
    await alepha.start();

    expect(await get(alepha, "/bonjour")).toBe(404);
    expect(await get(alepha, "/hello")).toBe("original");
    await alepha.stop();
  });

  it("moves the route from a subclass constructor, and keeps handler and use", async ({
    expect,
  }) => {
    const alepha = Alepha.create({ env: { SERVER_PORT: 0 } })
      .with({ provide: Api, use: MyApi })
      .with(Api);
    await alepha.start();

    expect(await get(alepha, "/hello")).toBe(404);
    expect(await get(alepha, "/bonjour")).toBe("original");
    expect(alepha.inject(Api).ran).toEqual([]);
    await alepha.stop();
  });
});
