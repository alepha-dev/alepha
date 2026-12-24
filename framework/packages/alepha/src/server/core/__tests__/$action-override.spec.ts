import { Alepha, createMiddleware, z } from "alepha";
import { describe, it } from "vitest";

import {
  $action,
  $middleware,
  ForbiddenError,
  InternalServerError,
  ServerProvider,
} from "../index.ts";

/**
 * An action creates its route as soon as its class is created, so
 * `override()` moves it from a subclass constructor alone (#Q6268). Its
 * `handler` and `use` are replaced from anywhere before start (#Q6309).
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

  it("moves the route from a subclass constructor, and replaces handler and use", async ({
    expect,
  }) => {
    const alepha = Alepha.create({ env: { SERVER_PORT: 0 } })
      .with({ provide: Api, use: MyApi })
      .with(Api);
    await alepha.start();

    expect(await get(alepha, "/hello")).toBe(404);
    expect(await get(alepha, "/bonjour")).toBe("mine");
    expect(alepha.inject(Api).ran).toEqual(["mine"]);
    await alepha.stop();
  });

  it("replaces handler and use after registration: a listed middleware runs", async ({
    expect,
  }) => {
    class Guarded extends Api {
      deny = createMiddleware({
        name: "deny",
        handler: () => () => {
          throw new ForbiddenError("No.");
        },
      });
    }
    const alepha = Alepha.create({ env: { SERVER_PORT: 0 } }).with(Guarded);
    const { hello, deny } = alepha.inject(Guarded);
    hello.override({ handler: () => "mine" });
    expect(await hello.run()).toBe("mine");

    hello.override({ use: [deny] });
    await alepha.start();

    expect(hello.middlewares.map((it) => it.name)).toEqual(["deny"]);
    expect(await get(alepha, "/hello")).toBe(403);
    await expect(hello.run()).rejects.toThrow(ForbiddenError);
    await alepha.stop();
  });

  it("keeps a global $middleware around an overridden use", async ({
    expect,
  }) => {
    class Global extends Api {
      mark = (label: string) =>
        createMiddleware({
          name: label,
          handler:
            ({ next }) =>
            (...args) => {
              this.ran.push(label);
              return next(...args);
            },
        });
      own = this.mark("own");
      all = $middleware({ path: "/api", use: [this.mark("global")] });
    }
    const alepha = Alepha.create({ env: { SERVER_PORT: 0 } }).with(Global);
    alepha.inject(Global).hello.override({
      use: [alepha.inject(Global).own],
    });
    await alepha.start();

    expect(await get(alepha, "/hello")).toBe("original");
    expect(alepha.inject(Global).ran).toEqual(["global", "own"]);
    await alepha.stop();
  });

  it("filters the errors of an overridden handler by the declared errors", async ({
    expect,
  }) => {
    class Strict {
      hello = $action({
        method: "GET",
        path: "/strict",
        errors: [],
        schema: { response: z.text() },
        handler: () => "original",
      });
    }
    const { hello } = Alepha.create().inject(Strict);
    hello.override({
      handler: () => {
        throw new ForbiddenError("No.");
      },
    });
    await expect(hello.run()).rejects.toThrow(InternalServerError);
  });
});
