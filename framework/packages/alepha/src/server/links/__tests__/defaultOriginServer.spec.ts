import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha, z } from "alepha";
import { $action, ServerProvider } from "alepha/server";
import { describe, it } from "vitest";

import {
  $client,
  AlephaServerLinks,
  LinkProvider,
  linkOptionsAtom,
} from "../index.ts";

class Api {
  ping = $action({
    path: "/ping",
    method: "GET",
    schema: { response: z.text() },
    handler: () => "pong",
  });
}

describe("LinkProvider default origin, on the server", () => {
  it("never turns a local handler into a network call", async ({ expect }) => {
    // The default origin is a browser setting. Server-side, a host-less link
    // is the in-process handler, and SSR must keep calling it.
    const alepha = Alepha.create().with(AlephaServerLinks).with(Api);
    alepha.store.mut(linkOptionsAtom, (options) => ({
      ...options,
      hostname: "https://api.test",
    }));
    await alepha.start();

    const links = alepha.inject(LinkProvider);

    expect(links.defaultOrigin()).toBeUndefined();
    expect(await links.client<Api>().ping({})).toBe("pong");
  });

  it("sends .fetch() of a local action to this server's own address", async ({
    expect,
  }) => {
    const seen: string[] = [];
    class Echo {
      echo = $action({
        path: "/echo/:id",
        method: "GET",
        schema: { params: z.object({ id: z.text() }), response: z.text() },
        handler: ({ params, headers }) => {
          seen.push(headers.host ?? "in process");
          return params.id;
        },
      });
    }
    class Caller {
      api = $client<Echo>();
    }
    const alepha = Alepha.create({ env: { SERVER_PORT: 0 } })
      .with(AlephaServerLinks)
      .with(Echo);
    const { api } = alepha.inject(Caller);
    await alepha.start();
    const { host } = new URL(alepha.inject(ServerProvider).hostname);

    const response = await api.echo.fetch({ params: { id: "a" } });
    expect(response.status).toBe(200);
    expect(response.data).toBe("a");
    // A plain call stays in process.
    expect(await api.echo({ params: { id: "b" } })).toBe("b");

    expect(seen).toEqual([host, "in process"]);
  });

  it("sends it to the Unix socket of a server that listens on one", async ({
    expect,
  }) => {
    const dir = await mkdtemp(join(tmpdir(), "links-"));
    try {
      const alepha = Alepha.create({
        env: { SERVER_UNIX: join(dir, "s.sock") },
      })
        .with(AlephaServerLinks)
        .with(Api);
      await alepha.start();

      const response = await alepha
        .inject(LinkProvider)
        .client<Api>()
        .ping.fetch({});

      expect(response.data).toBe("pong");
      await alepha.stop();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
