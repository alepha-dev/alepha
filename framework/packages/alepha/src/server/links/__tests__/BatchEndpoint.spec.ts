import {
  $hook,
  $inject,
  AbortedError,
  Alepha,
  AlephaError,
  TimeoutError,
  z,
} from "alepha";
import type { LogEntry } from "alepha/logger";
import { DatabaseProvider, NodeSqliteProvider } from "alepha/orm";
import {
  $action,
  BadRequestError,
  HttpError,
  NotFoundError,
  ServerProvider,
} from "alepha/server";
import { describe, it } from "vitest";

import { ServerLinksProvider } from "../index.ts";

describe("POST /api/_batch", () => {
  it("should execute multiple actions in a single request", async ({
    expect,
  }) => {
    class App {
      ping = $action({
        path: "/ping",
        method: "GET",
        schema: { response: z.text() },
        handler: () => "pong",
      });
      echo = $action({
        method: "POST",
        path: "/echo",
        schema: {
          body: z.object({ message: z.text() }),
          response: z.text(),
        },
        handler: ({ body }) => body.message,
      });
    }

    const alepha = Alepha.create().with(App).with(ServerLinksProvider);
    await alepha.start();

    const res = await fetch(
      `${alepha.inject(ServerProvider).hostname}/api/_batch`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify([
          { action: "ping" },
          { action: "echo", body: { message: "hello" } },
        ]),
      },
    );

    const data = await res.json();

    expect(data).toHaveLength(2);
    expect(data[0]).toStrictEqual({
      action: "ping",
      status: 200,
      data: "pong",
    });
    expect(data[1]).toStrictEqual({
      action: "echo",
      status: 200,
      data: "hello",
    });
  });

  it("should return error for unknown action without affecting others", async ({
    expect,
  }) => {
    class App {
      ping = $action({
        path: "/ping",
        method: "GET",
        schema: { response: z.text() },
        handler: () => "pong",
      });
    }

    const alepha = Alepha.create().with(App).with(ServerLinksProvider);
    await alepha.start();

    const res = await fetch(
      `${alepha.inject(ServerProvider).hostname}/api/_batch`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify([{ action: "ping" }, { action: "nonExistent" }]),
      },
    );

    const data = await res.json();

    expect(data).toHaveLength(2);
    expect(data[0]).toStrictEqual({
      action: "ping",
      status: 200,
      data: "pong",
    });
    expect(data[1].action).toBe("nonExistent");
    expect(data[1].status).toBeGreaterThanOrEqual(400);
    expect(data[1].error).toBeDefined();
  });

  it("should return ordered results matching input order", async ({
    expect,
  }) => {
    class App {
      slow = $action({
        path: "/slow",
        method: "GET",
        schema: { response: z.text() },
        handler: async () => {
          await new Promise((resolve) => setTimeout(resolve, 50));
          return "slow";
        },
      });
      fast = $action({
        path: "/fast",
        method: "GET",
        schema: { response: z.text() },
        handler: () => "fast",
      });
    }

    const alepha = Alepha.create().with(App).with(ServerLinksProvider);
    await alepha.start();

    const res = await fetch(
      `${alepha.inject(ServerProvider).hostname}/api/_batch`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify([{ action: "slow" }, { action: "fast" }]),
      },
    );

    const data = await res.json();

    // Results should maintain input order even though fast finishes first
    expect(data[0]).toStrictEqual({
      action: "slow",
      status: 200,
      data: "slow",
    });
    expect(data[1]).toStrictEqual({
      action: "fast",
      status: 200,
      data: "fast",
    });
  });

  it("should reject batches exceeding max size", async ({ expect }) => {
    class App {
      ping = $action({ path: "/ping", method: "GET", handler: () => "pong" });
    }

    const alepha = Alepha.create().with(App).with(ServerLinksProvider);
    await alepha.start();

    const entries = Array.from({ length: 21 }, () => ({ action: "ping" }));

    const res = await fetch(
      `${alepha.inject(ServerProvider).hostname}/api/_batch`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(entries),
      },
    );

    expect(res.status).toBeGreaterThanOrEqual(400);
  });

  it("should not leak a 5xx message in production", async ({ expect }) => {
    class App {
      boom = $action({
        path: "/boom",
        method: "GET",
        schema: { response: z.text() },
        handler: () => {
          throw new AlephaError(
            "connect ECONNREFUSED db.internal:5432 (user=admin password=hunter2)",
          );
        },
      });
    }

    const alepha = Alepha.create({
      env: {
        NODE_ENV: "production",
        SERVER_PORT: 0,
        APP_SECRET: "test-secret",
      },
    })
      .with(App)
      .with(ServerLinksProvider);
    await alepha.start();

    const res = await fetch(
      `${alepha.inject(ServerProvider).hostname}/api/_batch`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify([{ action: "boom" }]),
      },
    );

    const data = await res.json();

    expect(data[0].status).toBe(500);
    expect(data[0].error).toBe("Internal Server Error");
    expect(JSON.stringify(data)).not.toContain("hunter2");
    expect(JSON.stringify(data)).not.toContain("db.internal");

    await alepha.stop();
  });

  it("rebuilds a declared 5xx as its class in production, without its details (#Q6797)", async ({
    expect,
  }) => {
    const StockUnavailable = HttpError.extend({
      name: "BATCH_STOCK_UNAVAILABLE",
      default: { status: 503 },
      schema: z.object({ warehouse: z.text() }),
    });

    class App {
      stock = $action({
        path: "/stock",
        method: "GET",
        errors: [StockUnavailable],
        schema: { response: z.text() },
        handler: () => {
          throw new StockUnavailable(
            { warehouse: "north", details: "db.internal:5432" },
            { message: "connect ECONNREFUSED db.internal:5432" },
          );
        },
      });
      slow = $action({
        path: "/slow",
        method: "GET",
        schema: { response: z.text() },
        handler: () => {
          throw new TimeoutError({ timeout: 2000 });
        },
      });
    }

    const alepha = Alepha.create({
      env: {
        NODE_ENV: "production",
        SERVER_PORT: 0,
        APP_SECRET: "test-secret",
      },
    })
      .with(App)
      .with(ServerLinksProvider);
    await alepha.start();
    const { hostname } = alepha.inject(ServerProvider);

    const res = await fetch(`${hostname}/api/_batch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify([{ action: "stock" }, { action: "slow" }]),
    });
    const entries = await res.json();

    for (const [i, path] of ["stock", "slow"].entries()) {
      const {
        action: _,
        status,
        error,
        name,
        requestId,
        errorData,
      } = entries[i];
      const alone = await fetch(`${hostname}/api/${path}`);
      expect(alone.status).toBe(status);
      // The same failure as the call sent alone, request id aside.
      expect(await alone.json()).toEqual({
        name,
        message: error,
        data: { ...errorData, status, requestId: expect.any(String) },
      });
      expect(requestId).toEqual(expect.any(String));
    }

    expect(entries[0].error).toBe("Internal Server Error");
    expect(entries[0].errorData).toStrictEqual({ warehouse: "north" });
    expect(entries[1].errorData).toStrictEqual({ timeout: 2000 });
    expect(JSON.stringify(entries)).not.toContain("db.internal");

    const rebuilt = HttpError.fromJSON({
      name: entries[0].name,
      message: entries[0].error,
      data: { ...entries[0].errorData, status: entries[0].status },
    });
    expect(rebuilt).toBeInstanceOf(StockUnavailable);
    expect(rebuilt.data).toMatchObject({ warehouse: "north", status: 503 });

    await alepha.stop();
  });

  it("should keep a 4xx message in production (client-facing)", async ({
    expect,
  }) => {
    class App {
      nope = $action({
        path: "/nope",
        method: "GET",
        schema: { response: z.text() },
        handler: () => {
          throw new BadRequestError("age must be a positive integer");
        },
      });
    }

    const alepha = Alepha.create({
      env: {
        NODE_ENV: "production",
        SERVER_PORT: 0,
        APP_SECRET: "test-secret",
      },
    })
      .with(App)
      .with(ServerLinksProvider);
    await alepha.start();

    const res = await fetch(
      `${alepha.inject(ServerProvider).hostname}/api/_batch`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify([{ action: "nope" }]),
      },
    );

    const data = await res.json();

    expect(data[0].status).toBe(400);
    expect(data[0].error).toContain("age");

    await alepha.stop();
  });

  it("should handle actions with params", async ({ expect }) => {
    class App {
      getUser = $action({
        method: "GET",
        path: "/users/:id",
        schema: {
          params: z.object({ id: z.text() }),
          response: z.object({ id: z.text(), name: z.text() }),
        },
        handler: ({ params }) => ({ id: params.id, name: `User ${params.id}` }),
      });
    }

    const alepha = Alepha.create().with(App).with(ServerLinksProvider);
    await alepha.start();

    const res = await fetch(
      `${alepha.inject(ServerProvider).hostname}/api/_batch`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify([
          { action: "getUser", params: { id: "1" } },
          { action: "getUser", params: { id: "2" } },
        ]),
      },
    );

    const data = await res.json();

    expect(data).toHaveLength(2);
    expect(data[0]).toStrictEqual({
      action: "getUser",
      status: 200,
      data: { id: "1", name: "User 1" },
    });
    expect(data[1]).toStrictEqual({
      action: "getUser",
      status: 200,
      data: { id: "2", name: "User 2" },
    });
  });
  describe("a batch cut short by its client (#Q6850)", () => {
    const deferred = () => {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    };

    const setup = async () => {
      const started = deferred();
      const errors: Error[] = [];
      const entries: LogEntry[] = [];

      class App {
        alepha = $inject(Alepha);
        slow = $action({
          path: "/slow",
          method: "GET",
          schema: { response: z.text() },
          handler: () => {
            const { signal } = this.alepha.context;
            started.resolve();
            return new Promise<string>((_, reject) => {
              signal.addEventListener("abort", () => reject(signal.reason), {
                once: true,
              });
            });
          },
        });
        boom = $action({
          path: "/boom",
          method: "GET",
          schema: { response: z.text() },
          handler: () => {
            throw new AlephaError("boom");
          },
        });
        ownAbort = $action({
          path: "/own-abort",
          method: "GET",
          schema: { response: z.text() },
          handler: () => {
            const own = new AbortController();
            own.abort(new AbortedError("the action's own fetch"));
            own.signal.throwIfAborted();
            return "never";
          },
        });
        onError = $hook({
          on: "server:request:error",
          handler: ({ error }) => {
            errors.push(error);
          },
        });
        onLog = $hook({
          on: "log:entry",
          handler: ({ entry }) => {
            entries.push(entry);
          },
        });
      }

      const alepha = Alepha.create({ env: { LOG_LEVEL: "debug" } })
        .with(App)
        .with(ServerLinksProvider);
      await alepha.start();
      const batch = (actions: string[], signal?: AbortSignal) =>
        fetch(`${alepha.inject(ServerProvider).hostname}/api/_batch`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(actions.map((action) => ({ action }))),
          signal,
        });
      return { started, errors, entries, batch };
    };

    const disconnect = async (
      world: Awaited<ReturnType<typeof setup>>,
      actions: string[],
    ) => {
      const from = world.entries.length;
      const client = new AbortController();
      const response = world.batch(actions, client.signal);
      await world.started.promise;
      client.abort();
      await response.catch(() => undefined);
      // The handler goes on after the client left: wait for the line of the
      // aborted entry, whatever its level, rather than a fixed delay.
      const logged = () =>
        world.entries
          .slice(from)
          .some(
            (it) =>
              it.message.startsWith("Batch action") &&
              JSON.stringify(it.data).includes("slow"),
          );
      for (let attempt = 0; attempt < 200 && !logged(); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      if (!logged()) throw new AlephaError("The aborted entry never ended");
      return world.entries.slice(from);
    };

    it("reports nothing and logs nothing above debug", async ({ expect }) => {
      const world = await setup();
      const lines = await disconnect(world, ["slow"]);
      // What follows the entry (the reply, its hooks) has its turn too.
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(world.errors).toEqual([]);
      expect(
        lines.filter((it) => ["WARN", "ERROR"].includes(it.level)),
      ).toEqual([]);
    });

    it("still reports a real failure in the same batch", async ({ expect }) => {
      const world = await setup();
      await disconnect(world, ["boom", "slow"]);

      expect(world.errors.map((it) => it.message)).toEqual(["boom"]);
    });

    it("still reports an abort that is not the request's own", async ({
      expect,
    }) => {
      const world = await setup();
      const res = await world.batch(["ownAbort"]);

      expect((await res.json())[0].status).toBe(500);
      expect(world.errors.map((it) => it.message)).toEqual([
        "the action's own fetch",
      ]);
    });
  });

  it("reports a failing sub-request through server:request:error, like any other 5xx", async ({
    expect,
  }) => {
    // ⚠️ Regression guard for a production blind spot (2026-08-11). This
    // endpoint answers 200 with a per-entry error, which is right for the
    // HTTP contract and was silently wrong for observability: `allSettled`
    // caught every sub-request failure, so `ServerRouterProvider.errorHandler`
    // , the only emitter of `server:request:error` , never ran for it. Everything
    // downstream of that event (the error logger, the log buffer, crash
    // reporting) therefore saw nothing.
    //
    // It is the path the React client uses BY DEFAULT, so on an app whose
    // pages are client-rendered this was not an edge case: it was every API
    // failure the app ever had. Lore's crash inbox sat empty through an
    // outage in which every analytics read was 500ing.
    class App {
      boom = $action({
        path: "/boom",
        method: "GET",
        schema: { response: z.text() },
        handler: () => {
          throw new AlephaError("boom");
        },
      });
    }

    const alepha = Alepha.create().with(App).with(ServerLinksProvider);
    const seen: Array<{ path?: string; message: string }> = [];
    alepha.events.on("server:request:error", ({ route, error }) => {
      seen.push({ path: route?.path, message: error.message });
    });
    await alepha.start();

    try {
      const res = await fetch(
        `${alepha.inject(ServerProvider).hostname}/api/_batch`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify([{ action: "boom" }]),
        },
      );

      // The envelope itself is unchanged: still 200, still one entry.
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data).toHaveLength(1);
      expect(data[0].status).toBe(500);

      expect(seen).toHaveLength(1);
      expect(seen[0].message).toBe("boom");
      // The failing action's own path, not `/api/_batch`: a report that
      // blames the batch endpoint names the one route that is always
      // innocent.
      expect(seen[0].path).toBe("/api/boom");
    } finally {
      await alepha.stop();
    }
  });
  it("names a failed entry and carries the batch's request id (#Q3104)", async ({
    expect,
  }) => {
    class App {
      missing = $action({
        path: "/missing",
        method: "GET",
        schema: { response: z.text() },
        handler: () => {
          throw new NotFoundError("No such file");
        },
      });
      broken = $action({
        path: "/broken",
        method: "GET",
        schema: { response: z.text() },
        handler: () => {
          throw new AlephaError("internal detail");
        },
      });
    }

    const alepha = Alepha.create().with(App).with(ServerLinksProvider);
    await alepha.start();

    const res = await fetch(
      `${alepha.inject(ServerProvider).hostname}/api/_batch`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-request-id": "req-batch-q3104",
        },
        body: JSON.stringify([{ action: "missing" }, { action: "broken" }]),
      },
    );

    const data = await res.json();

    expect(data[0]).toStrictEqual({
      action: "missing",
      status: 404,
      error: "No such file",
      name: "NOT_FOUND",
      requestId: "req-batch-q3104",
    });
    expect(data[1].status).toBe(500);
    expect(data[1].requestId).toBe("req-batch-q3104");
  });
});

describe("POST /api/_batch Server-Timing", () => {
  it("times each entry, named by its action and indexed", async ({
    expect,
  }) => {
    class App {
      fast = $action({
        path: "/fast",
        method: "GET",
        schema: { response: z.text() },
        handler: () => "fast",
      });
      slow = $action({
        path: "/slow",
        method: "GET",
        schema: { response: z.text() },
        handler: async () => {
          await new Promise((resolve) => setTimeout(resolve, 200));
          return "slow";
        },
      });
    }

    const alepha = Alepha.create().with(App).with(ServerLinksProvider);
    await alepha.start();

    const res = await fetch(
      `${alepha.inject(ServerProvider).hostname}/api/_batch`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify([
          { action: "fast" },
          { action: "slow" },
          { action: "fast" },
        ]),
      },
    );
    await res.json();

    const timing = res.headers.get("server-timing") ?? "";
    const metric = (name: string, index: number) =>
      new RegExp(`${name};desc="#${index}";dur=([0-9.]+)`).exec(timing);
    const fast0 = metric("fast", 0);
    const fast2 = metric("fast", 2);
    const slow = metric("slow", 1);
    expect(fast0).not.toBeNull();
    expect(fast2).not.toBeNull();
    expect(slow).not.toBeNull();
    // Against the slow entry, never a number of milliseconds: a loaded machine
    // stretches every entry. One charged with the slow one's time takes about
    // as long as it does, so half of it tells the two apart.
    const half = Number(slow![1]) / 2;
    expect(half).toBeGreaterThanOrEqual(95);
    expect(Number(fast0![1])).toBeLessThan(half);
    expect(Number(fast2![1])).toBeLessThan(half);
  });

  it("attributes a slow synchronous entry to itself, not its fast siblings, on a sync SQLite driver", async ({
    expect,
  }) => {
    class App {
      fastBefore = $action({
        path: "/fast-before",
        method: "GET",
        schema: { response: z.text() },
        handler: async () => {
          // Two awaits so concurrent execution would still have this entry
          // in flight when `slowSync` blocks the event loop.
          await Promise.resolve();
          await Promise.resolve();
          return "fast-before";
        },
      });
      slowSync = $action({
        path: "/slow-sync",
        method: "GET",
        schema: { response: z.text() },
        handler: async () => {
          await Promise.resolve();
          const until = performance.now() + 200;
          while (performance.now() < until) {
            // Simulates a synchronous SQLite query blocking the JS thread.
          }
          return "slow-sync";
        },
      });
      fastAfter = $action({
        path: "/fast-after",
        method: "GET",
        schema: { response: z.text() },
        handler: async () => {
          await Promise.resolve();
          return "fast-after";
        },
      });
    }

    const alepha = Alepha.create({
      env: { DATABASE_URL: ":memory:", LOG_LEVEL: "error" },
    })
      .with({ provide: DatabaseProvider, use: NodeSqliteProvider })
      .with(App)
      .with(ServerLinksProvider);
    await alepha.start();

    try {
      expect(alepha.get("alepha.orm.sync")).toBe(true);

      const res = await fetch(
        `${alepha.inject(ServerProvider).hostname}/api/_batch`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify([
            { action: "fastBefore" },
            { action: "slowSync" },
            { action: "fastAfter" },
          ]),
        },
      );
      const data = await res.json();
      expect(data.map((entry: any) => entry.data)).toStrictEqual([
        "fast-before",
        "slow-sync",
        "fast-after",
      ]);

      const timing = res.headers.get("server-timing") ?? "";
      const dur = (name: string, index: number) => {
        const match = new RegExp(`${name};desc="#${index}";dur=([0-9.]+)`).exec(
          timing,
        );
        expect(match).not.toBeNull();
        return Number(match![1]);
      };

      // Half of the slow entry, for the reason given in the test above.
      const half = dur("slowSync", 1) / 2;
      expect(half).toBeGreaterThanOrEqual(95);
      expect(dur("fastBefore", 0)).toBeLessThan(half);
      expect(dur("fastAfter", 2)).toBeLessThan(half);
    } finally {
      await alepha.stop();
    }
  });

  it("still isolates errors across entries when running sequentially", async ({
    expect,
  }) => {
    class App {
      first = $action({
        path: "/first",
        method: "GET",
        schema: { response: z.text() },
        handler: () => "one",
      });
      boom = $action({
        path: "/boom",
        method: "GET",
        schema: { response: z.text() },
        handler: () => {
          throw new NotFoundError("Missing");
        },
      });
      third = $action({
        path: "/third",
        method: "GET",
        schema: { response: z.text() },
        handler: () => "three",
      });
    }

    const alepha = Alepha.create().with(App).with(ServerLinksProvider);
    alepha.store.set("alepha.orm.sync" as any, true, {
      skipEvents: true,
      skipContext: true,
    });
    await alepha.start();

    const res = await fetch(
      `${alepha.inject(ServerProvider).hostname}/api/_batch`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify([
          { action: "first" },
          { action: "boom" },
          { action: "third" },
        ]),
      },
    );
    const data = await res.json();

    expect(data).toHaveLength(3);
    expect(data[0]).toStrictEqual({
      action: "first",
      status: 200,
      data: "one",
    });
    expect(data[1]).toMatchObject({ action: "boom", status: 404 });
    expect(data[2]).toStrictEqual({
      action: "third",
      status: 200,
      data: "three",
    });
  });
});
