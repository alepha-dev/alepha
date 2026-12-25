import { $hook, $inject, Alepha, type Middleware, z } from "alepha";
import { currentUserAtom, SecurityProvider } from "alepha/security";
import {
  $action,
  $middleware,
  ForbiddenError,
  type ServerRequest,
  ServerProvider,
  ServerRouterProvider,
} from "alepha/server";
import { describe, it } from "vitest";

import {
  $remote,
  AlephaServerLinks,
  type HttpClientLink,
  LinkProvider,
} from "../index.ts";

/**
 * A service only other services may call. `secret` answers with the
 * credentials it received.
 */
class Internal {
  secret = $action({
    path: "/secret",
    method: "GET",
    schema: { response: z.text() },
    handler: ({ headers }) =>
      `authorization=${headers.authorization ?? "none"} cookie=${headers.cookie ?? "none"}`,
  });
}

const env = { LOG_LEVEL: "error" as const };

const startInternal = async () => {
  const internal = Alepha.create({ env })
    .with(AlephaServerLinks)
    .with(Internal);
  await internal.start();
  return internal.inject(ServerProvider).hostname;
};

const startFront = async (front: new () => object) => {
  const alepha = Alepha.create({ env }).with(AlephaServerLinks).with(front);
  await alepha.start();
  return alepha.inject(ServerProvider).hostname;
};

const credentials = {
  authorization: "Bearer caller",
  cookie: "session=caller",
};

const batch = async (host: string, actions: string[]) => {
  const response = await fetch(`${host}/api/_batch`, {
    method: "POST",
    headers: { "content-type": "application/json", ...credentials },
    body: JSON.stringify(actions.map((action) => ({ action }))),
  });
  const entries: Array<Record<string, unknown>> = await response.json();
  // The request id differs per request and is not what these tests compare.
  return entries.map(({ requestId: _requestId, ...entry }) => entry);
};

describe("POST /api/_batch and $remote", () => {
  it("does not reach the actions of a $remote declared without proxy", async ({
    expect,
  }) => {
    const internalUrl = await startInternal();
    class Front {
      svc = $remote({ url: internalUrl });
      ping = $action({
        path: "/ping",
        method: "GET",
        schema: { response: z.text() },
        handler: () => "pong",
      });
    }
    const front = await startFront(Front);

    // What a direct call can reach: the registry lists `ping` alone, and
    // there is no route to the remote's action.
    const registry = await fetch(`${front}/api/_links`).then((it) => it.json());
    expect(Object.keys(registry.actions)).toEqual(["ping"]);
    expect((await fetch(`${front}/api/svc/secret`)).status).toBe(404);

    const [secret, unknown, ping] = await batch(front, [
      "secret",
      "noSuchAction",
      "ping",
    ]);

    // Answered exactly as a name that does not exist.
    expect(unknown.error).toBe("Action noSuchAction not found.");
    expect(secret).toStrictEqual({
      ...unknown,
      action: "secret",
      error: "Action secret not found.",
      errorData: { action: "secret" },
    });
    expect(secret.status).toBe(401);
    expect(secret.data).toBeUndefined();
    expect(ping).toStrictEqual({ action: "ping", status: 200, data: "pong" });
  });

  it("does not reach the actions of a $remote whose proxy is disabled", async ({
    expect,
  }) => {
    const internalUrl = await startInternal();
    class Front {
      svc = $remote({ url: internalUrl, proxy: { disabled: true } });
    }
    const front = await startFront(Front);

    const registry = await fetch(`${front}/api/_links`).then((it) => it.json());
    expect(registry.actions).toStrictEqual({});
    expect((await fetch(`${front}/api/svc/secret`)).status).toBe(404);

    const [secret] = await batch(front, ["secret"]);

    expect(secret.status).toBe(401);
    expect(secret.data).toBeUndefined();
  });

  it("forwards to a proxied $remote the credentials its proxy route forwards", async ({
    expect,
  }) => {
    const internalUrl = await startInternal();
    class Default {
      svc = $remote({ url: internalUrl, proxy: true });
    }
    class Nothing {
      svc = $remote({ url: internalUrl, proxy: { forward: [] } });
    }
    class Both {
      svc = $remote({
        url: internalUrl,
        proxy: { forward: ["cookie", "authorization"] },
      });
    }

    class Unset {
      svc = $remote({ url: internalUrl, proxy: { forward: undefined } });
    }

    for (const Front of [Default, Nothing, Both, Unset]) {
      const front = await startFront(Front);

      const direct = await fetch(`${front}/api/svc/secret`, {
        headers: credentials,
      }).then((it) => it.text());
      const [batched] = await batch(front, ["secret"]);

      expect(batched).toStrictEqual({
        action: "secret",
        status: 200,
        data: direct,
      });
    }

    // And the three differ, so the comparison above is not vacuous.
    const seen = async (Front: new () => object) =>
      (await batch(await startFront(Front), ["secret"]))[0].data;
    expect(await seen(Default)).toBe("authorization=Bearer caller cookie=none");
    expect(await seen(Nothing)).toBe("authorization=none cookie=none");
    expect(await seen(Both)).toBe(
      "authorization=Bearer caller cookie=session=caller",
    );
    expect(await seen(Unset)).toBe("authorization=Bearer caller cookie=none");
  });

  it("reaches a $remote declared noInternal as its proxy route does, and no internal client reaches it", async ({
    expect,
  }) => {
    const internalUrl = await startInternal();
    class Default {
      svc = $remote({ url: internalUrl, proxy: { noInternal: true } });
    }
    class Nothing {
      svc = $remote({
        url: internalUrl,
        proxy: { noInternal: true, forward: [] },
      });
    }
    class Both {
      svc = $remote({
        url: internalUrl,
        proxy: { noInternal: true, forward: ["cookie", "authorization"] },
      });
    }

    const seen: unknown[] = [];
    for (const Front of [Default, Nothing, Both]) {
      const alepha = Alepha.create({ env }).with(AlephaServerLinks).with(Front);
      await alepha.start();
      const front = alepha.inject(ServerProvider).hostname;

      const direct = await fetch(`${front}/api/svc/secret`, {
        headers: credentials,
      }).then((it) => it.text());
      // Nothing read `/api/_links` here: the batch finds the action alone.
      const [first, unknown, second] = await batch(front, [
        "secret",
        "noSuchAction",
        "secret",
      ]);

      const entry = { action: "secret", status: 200, data: direct };
      expect(first).toStrictEqual(entry);
      expect(second).toStrictEqual(entry);
      expect(unknown.status).toBe(401);
      expect(unknown.error).toBe("Action noSuchAction not found.");
      await expect(
        alepha.context.run(() => alepha.inject(LinkProvider).follow("secret")),
      ).rejects.toThrow("Action secret not found.");
      seen.push(direct);
    }
    expect(seen).toEqual([
      "authorization=Bearer caller cookie=none",
      "authorization=none cookie=none",
      "authorization=Bearer caller cookie=session=caller",
    ]);
  });

  it("says the remote did not answer rather than that its action does not exist", async ({
    expect,
  }) => {
    class Front {
      svc = $remote({
        url: "http://127.0.0.1:1",
        proxy: { noInternal: true },
      });
      ping = $action({
        path: "/ping",
        method: "GET",
        schema: { response: z.text() },
        handler: () => "pong",
      });
    }
    const [secret, ping] = await batch(await startFront(Front), [
      "secret",
      "ping",
    ]);

    expect(secret.status).toBe(503);
    expect(secret.error).toBe("Remote 'svc' does not answer");
    expect(ping.data).toBe("pong");
  });

  it("is refused by the beforeRequest that refuses the proxy route, with the same status", async ({
    expect,
  }) => {
    const internalUrl = await startInternal();
    for (const noInternal of [false, true]) {
      class Front {
        svc = $remote({
          url: internalUrl,
          proxy: {
            noInternal,
            beforeRequest: () => {
              throw new ForbiddenError("Not for you");
            },
          },
        });
      }
      const front = await startFront(Front);

      expect((await fetch(`${front}/api/svc/secret`)).status).toBe(403);
      const [secret] = await batch(front, ["secret"]);

      expect(secret.status).toBe(403);
      expect(secret.error).toBe("Not for you");
      expect(secret.data).toBeUndefined();
    }
  });

  it("gives beforeRequest, rewrite and afterResponse what the proxy route gives them", async ({
    expect,
  }) => {
    class Orders {
      update = $action({
        method: "PUT",
        path: "/orders/:id",
        schema: {
          params: z.object({ id: z.text() }),
          query: z.object({ dry: z.text().optional() }),
          body: z.object({ label: z.text() }),
          response: z.record(z.text(), z.any()),
        },
        handler: ({ params, query, body, headers }) => ({
          id: params.id,
          dry: query.dry,
          label: body.label,
          version: headers["x-version"],
          token: headers["x-token"],
          authorization: headers.authorization ?? "none",
          cookie: headers.cookie ?? "none",
        }),
      });
    }
    const orders = Alepha.create({ env }).with(AlephaServerLinks).with(Orders);
    await orders.start();
    const url = orders.inject(ServerProvider).hostname;

    for (const noInternal of [false, true]) {
      const seen: unknown[] = [];
      class Front {
        orders = $remote({
          url,
          proxy: {
            noInternal,
            rewrite: (target) => {
              seen.push(["rewrite", target.pathname, target.search]);
              target.pathname = target.pathname.replace("/api/orders", "/api");
            },
            beforeRequest: (request, proxied) => {
              seen.push([
                "before",
                request.method,
                request.url.pathname,
                request.url.search,
                request.params,
                request.query,
                request.headers["content-type"],
                request.headers["content-length"],
                request.headers["x-version"],
                request.metadata.routePath,
                request.metadata.routeMethod,
              ]);
              proxied.headers = new Headers(proxied.headers);
              proxied.headers.set("x-token", "mine");
            },
            afterResponse: (request, response) => {
              seen.push(["after", response.status]);
              request.reply.headers["set-cookie"] = ["seen=1"];
            },
          },
        });
      }
      const front = await startFront(Front);
      const headers = {
        "content-type": "application/json",
        "x-version": "7",
        ...credentials,
      };

      const direct = await fetch(`${front}/api/orders/orders/a%2Fb?dry=yes`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ label: "é" }),
      });
      const routed = seen.splice(0);
      const batched = await fetch(`${front}/api/_batch`, {
        method: "POST",
        headers,
        body: JSON.stringify([
          {
            action: "update",
            params: { id: "a/b" },
            query: { dry: "yes" },
            body: { label: "é" },
          },
        ]),
      });
      const [entry] = await batched.json();

      expect(seen).toEqual(routed);
      expect(routed).toHaveLength(3);
      expect(entry).toEqual({
        action: "update",
        status: 200,
        data: await direct.json(),
      });
      expect(entry.data).toEqual({
        id: "a/b",
        dry: "yes",
        label: "é",
        version: "7",
        token: "mine",
        authorization: "Bearer caller",
        cookie: "none",
      });
      expect(direct.headers.getSetCookie()).toEqual(["seen=1"]);
      expect(batched.headers.getSetCookie()).toEqual(["seen=1"]);
    }
  });

  it("is refused by the $middleware that refuses the proxy route, with the same status", async ({
    expect,
  }) => {
    const internalUrl = await startInternal();
    const guard: Middleware = () => {
      return (() => {
        throw new ForbiddenError("Not for you");
      }) as never;
    };
    for (const noInternal of [false, true]) {
      for (const hooks of [{}, { beforeRequest: () => {} }]) {
        class Front {
          svc = $remote({ url: internalUrl, proxy: { noInternal, ...hooks } });
          guard = $middleware({ path: "/api/svc", use: [guard] });
        }
        const front = await startFront(Front);

        expect((await fetch(`${front}/api/svc/secret`)).status).toBe(403);
        const [secret] = await batch(front, ["secret"]);

        expect(secret.status).toBe(403);
        expect(secret.error).toBe("Not for you");
        expect(secret.data).toBeUndefined();
      }
    }
  });

  it("runs a $middleware of the proxy's path only where it covers the action's route, one registered later included", async ({
    expect,
  }) => {
    class Items {
      read = $action({
        method: "GET",
        path: "/items",
        schema: { response: z.text() },
        handler: () => "read",
      });
      write = $action({
        method: "POST",
        path: "/items/write",
        schema: { response: z.text() },
        handler: () => "written",
      });
    }
    const items = Alepha.create({ env }).with(AlephaServerLinks).with(Items);
    await items.start();
    const url = items.inject(ServerProvider).hostname;

    const seen: string[] = [];
    const trace =
      (label: string): Middleware =>
      (next) =>
        ((request: ServerRequest) => {
          seen.push(`${label} ${request.method} ${request.url.pathname}`);
          return next(request);
        }) as never;
    class Front {
      router = $inject(ServerRouterProvider);
      svc = $remote({ url, proxy: true });
      posts = $middleware({
        path: "/api/svc",
        method: "POST",
        use: [trace("posts")],
      });
      excluded = $middleware({
        path: "/api",
        exclude: ["/api/svc", "/api/_batch"],
        use: [trace("excluded")],
      });
      other = $middleware({ path: "/api/other", use: [trace("other")] });
      late = $hook({
        on: "ready",
        handler: () => {
          this.router.pushMiddleware("/api/svc/*", [trace("late")], {
            method: "GET",
          });
        },
      });
    }
    const front = await startFront(Front);

    await fetch(`${front}/api/svc/items`);
    await fetch(`${front}/api/svc/items/write`, { method: "POST" });
    const routed = seen.splice(0);
    const entries = await batch(front, ["read", "write"]);

    expect(routed).toEqual([
      "late GET /api/svc/items",
      "posts POST /api/svc/items/write",
    ]);
    expect(seen.toSorted()).toEqual(routed.toSorted());
    expect(entries.map((it) => it.data)).toEqual(["read", "written"]);
  });

  it("answers with what a $middleware of the proxy's path answers by itself", async ({
    expect,
  }) => {
    const internalUrl = await startInternal();
    const answer: Middleware = () => (() => ({ from: "middleware" })) as never;
    class Front {
      svc = $remote({ url: internalUrl, proxy: true });
      answer = $middleware({ path: "/api/svc", use: [answer] });
    }
    const front = await startFront(Front);

    const direct = await fetch(`${front}/api/svc/secret`);
    const [secret] = await batch(front, ["secret"]);

    expect(await direct.json()).toEqual({ from: "middleware" });
    expect(secret).toEqual({
      action: "secret",
      status: 200,
      data: { from: "middleware" },
    });
  });

  it("keeps what a $middleware of the proxy's path puts in the context, a user included, from the other entries", async ({
    expect,
  }) => {
    class Slow {
      slow = $action({
        method: "GET",
        path: "/slow",
        schema: { response: z.text() },
        handler: async () => {
          await new Promise((resolve) => setTimeout(resolve, 150));
          return "slow";
        },
      });
    }
    const slow = Alepha.create({ env }).with(AlephaServerLinks).with(Slow);
    await slow.start();
    const url = slow.inject(ServerProvider).hostname;

    const system = { id: "system", roles: ["admin"] };
    const later = () => new Promise((resolve) => setTimeout(resolve, 50));
    class Front {
      alepha = $inject(Alepha);
      security = $inject(SecurityProvider);
      svc = $remote({ url, proxy: true });
      seen: unknown[] = [];
      asSystem = $middleware({
        path: "/api/svc",
        use: [
          ((next) => (request: ServerRequest) =>
            this.security.runAs(system, async () => {
              const result = await next(request);
              this.seen.push(this.alepha.store.get(currentUserAtom)?.id);
              return result;
            })) as Middleware,
        ],
      });
      who = $action({
        method: "GET",
        path: "/who",
        schema: { response: z.text() },
        handler: async () => {
          await later();
          return this.alepha.store.get(currentUserAtom)?.id ?? "nobody";
        },
      });
    }
    const alepha = Alepha.create({ env }).with(AlephaServerLinks).with(Front);
    await alepha.start();
    const front = alepha.inject(ServerProvider).hostname;

    const entries = await batch(front, ["slow", "who", "slow"]);

    expect(entries.map((it) => it.data)).toEqual(["slow", "nobody", "slow"]);
    expect(alepha.inject(Front).seen).toEqual(["system", "system"]);
  });

  it("sends the cookies a $middleware of the proxy's path set before it refused", async ({
    expect,
  }) => {
    const internalUrl = await startInternal();
    const refuse: Middleware = () =>
      ((request: ServerRequest) => {
        request.reply.headers["set-cookie"] = ["seen=1"];
        throw new ForbiddenError("Not for you");
      }) as never;
    class Front {
      svc = $remote({ url: internalUrl, proxy: true });
      refuse = $middleware({ path: "/api/svc", use: [refuse] });
    }
    const front = await startFront(Front);

    const direct = await fetch(`${front}/api/svc/secret`);
    const batched = await fetch(`${front}/api/_batch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify([{ action: "secret" }]),
    });

    expect((await batched.json())[0].status).toBe(403);
    expect(direct.headers.getSetCookie()).toEqual(["seen=1"]);
    expect(batched.headers.getSetCookie()).toEqual(["seen=1"]);
  });

  it("keeps the entries of one batch apart, and follows target and timeout", async ({
    expect,
  }) => {
    class Slow {
      echo = $action({
        method: "GET",
        path: "/echo/:id",
        schema: {
          params: z.object({ id: z.text() }),
          response: z.text(),
        },
        handler: async ({ params }) => {
          if (params.id === "slow") {
            await new Promise((resolve) => setTimeout(resolve, 2_000));
          }
          return `slow:${params.id}`;
        },
      });
    }
    class Listed {
      echo = $action({
        method: "GET",
        path: "/echo/:id",
        schema: {
          params: z.object({ id: z.text() }),
          response: z.text(),
        },
        handler: () => "listed",
      });
    }
    const slow = Alepha.create({ env }).with(AlephaServerLinks).with(Slow);
    const listed = Alepha.create({ env }).with(AlephaServerLinks).with(Listed);
    await slow.start();
    await listed.start();
    class Front {
      svc = $remote({
        url: listed.inject(ServerProvider).hostname,
        proxy: {
          target: slow.inject(ServerProvider).hostname,
          timeout: [300, "milliseconds"],
        },
      });
    }
    const front = await startFront(Front);

    const response = await fetch(`${front}/api/_batch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(
        ["a", "slow", "b"].map((id) => ({ action: "echo", params: { id } })),
      ),
    });
    const [a, late, b] = await response.json();

    expect((await fetch(`${front}/api/svc/echo/slow`)).status).toBe(503);
    expect(a.data).toBe("slow:a");
    expect(late.status).toBe(503);
    expect(b.data).toBe("slow:b");
  });

  it("refuses a path parameter that would leave the action's own path", async ({
    expect,
  }) => {
    class Shop {
      admin = $action({
        method: "GET",
        path: "/items/:id",
        schema: { params: z.object({ id: z.text() }), response: z.text() },
        handler: ({ params }) => `admin ${params.id}`,
      });
      tenant = $action({
        method: "GET",
        path: "/:tenant/items/:id",
        schema: {
          params: z.object({ tenant: z.text(), id: z.text() }),
          response: z.text(),
        },
        handler: ({ params }) => `tenant ${params.tenant} ${params.id}`,
      });
    }
    const shop = Alepha.create({ env }).with(AlephaServerLinks).with(Shop);
    await shop.start();
    const url = shop.inject(ServerProvider).hostname;
    class Guarded {
      svc = $remote({
        url,
        proxy: {
          beforeRequest: (request) => {
            if (request.url.pathname.startsWith("/api/svc/items/")) {
              throw new ForbiddenError("Not for you");
            }
          },
        },
      });
    }
    class Plain {
      svc = $remote({ url, proxy: true });
    }

    for (const Front of [Guarded, Plain]) {
      const front = await startFront(Front);
      const response = await fetch(`${front}/api/_batch`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify([
          { action: "tenant", params: { tenant: "..", id: "9" } },
          { action: "tenant", params: { tenant: ".", id: "9" } },
          { action: "tenant", params: { tenant: "a..b", id: "9" } },
          { action: "admin", params: { id: "9" } },
        ]),
      });
      const [up, here, dotted, admin] = await response.json();

      expect(up.status).toBe(400);
      expect(here.status).toBe(400);
      expect(dotted.data).toBe("tenant a..b 9");
      expect(admin.status).toBe(Front === Guarded ? 403 : 200);
    }
  });

  it("gives beforeRequest the caller's headers on the raw request too", async ({
    expect,
  }) => {
    const internalUrl = await startInternal();
    let raw: Request | undefined;
    class Front {
      svc = $remote({
        url: internalUrl,
        proxy: {
          beforeRequest: (request) => {
            raw = request.raw.web?.req;
          },
        },
      });
    }
    const front = await startFront(Front);

    const [secret] = await batch(front, ["secret"]);

    expect(secret.status).toBe(200);
    expect(raw?.method).toBe("GET");
    expect(new URL(raw!.url).pathname).toBe("/api/svc/secret");
    expect(raw?.headers.get("cookie")).toBe("session=caller");
  });

  it("answers an intercepted remote's own refusal as the remote gave it", async ({
    expect,
  }) => {
    class Refusing {
      refuse = $action({
        method: "GET",
        path: "/refuse",
        schema: { response: z.text() },
        handler: () => {
          throw new ForbiddenError("Said the remote");
        },
      });
    }
    const remote = Alepha.create({ env })
      .with(AlephaServerLinks)
      .with(Refusing);
    await remote.start();
    class Front {
      svc = $remote({
        url: remote.inject(ServerProvider).hostname,
        proxy: { beforeRequest: () => {} },
      });
    }
    const [refused] = await batch(await startFront(Front), ["refuse"]);

    expect(refused.status).toBe(403);
    expect(refused.name).toBe("FORBIDDEN");
    expect(refused.error).toBe("Said the remote");
  });

  it("reaches the remote /api/_links names when two share an action", async ({
    expect,
  }) => {
    class Other {
      secret = $action({
        path: "/secret",
        method: "GET",
        schema: { response: z.text() },
        handler: () => "other",
      });
    }
    const other = Alepha.create({ env }).with(AlephaServerLinks).with(Other);
    await other.start();
    const internalUrl = await startInternal();
    class Front {
      a = $remote({ url: internalUrl, proxy: true });
      b = $remote({
        url: other.inject(ServerProvider).hostname,
        proxy: { noInternal: true },
      });
    }
    const front = await startFront(Front);

    const registry = await fetch(`${front}/api/_links`).then((it) => it.json());
    const [secret] = await batch(front, ["secret"]);

    expect(registry.actions.secret.service).toBe("b");
    expect(secret.data).toBe("other");
  });

  it("answers with the local action when a remote exposes one of the same name", async ({
    expect,
  }) => {
    const internalUrl = await startInternal();
    for (const proxy of [false, true]) {
      class Front {
        svc = $remote({ url: internalUrl, proxy });
        secret = $action({
          path: "/secret",
          method: "GET",
          schema: { response: z.text() },
          handler: () => "local",
        });
      }
      const alepha = Alepha.create({ env }).with(AlephaServerLinks).with(Front);
      await alepha.start();
      const front = alepha.inject(ServerProvider).hostname;

      const [secret] = await batch(front, ["secret"]);
      const called = await alepha.context.run(() =>
        alepha.inject(LinkProvider).follow("secret"),
      );

      expect(secret).toStrictEqual({
        action: "secret",
        status: 200,
        data: "local",
      });
      expect(called).toBe("local");
    }
  });
});

describe("LinkProvider.registerLink", () => {
  const local: HttpClientLink = {
    name: "secret",
    path: "/secret",
    handler: () => "local",
  };
  const remote: HttpClientLink = {
    name: "secret",
    path: "/secret",
    host: "http://internal.example.app",
    service: "svc",
  };

  it("keeps a local action over a remote one of the same name, in both orders", ({
    expect,
  }) => {
    for (const order of [
      [local, remote],
      [remote, local],
    ]) {
      const links = Alepha.create().inject(LinkProvider);

      for (const link of order) {
        links.registerLink(link);
      }

      expect(links.getServerLinks()).toStrictEqual([local]);
    }
  });
});
