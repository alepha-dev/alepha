import { afterEach, describe, expect, it } from "bun:test";

import { Alepha, AlephaError, z } from "alepha";

import { $route, $sse, AlephaServer, ServerProvider } from "../index.ts";

/**
 * A stream that fails on Bun answers as it does on Node (#Q6732): a 500 while
 * nothing is sent, a broken connection afterwards.
 */
describe("ServerProvider streaming errors (bun)", () => {
  let alepha: Alepha;

  afterEach(async () => {
    await alepha?.stop().catch(() => {});
  });

  const headers = { "accept-encoding": "identity" };

  const start = async (App: new () => object) => {
    alepha = Alepha.create({
      env: { NODE_ENV: "test", LOG_LEVEL: "silent" },
    })
      .with(App)
      .with(AlephaServer);
    await alepha.start();
    return alepha.inject(ServerProvider).hostname;
  };

  it("answers 500 when a web stream fails before its first chunk", async () => {
    class App {
      sync = $route({
        path: "/sync",
        handler: ({ reply }) => {
          reply.body = new ReadableStream({
            pull(controller) {
              controller.error(new AlephaError("render crashed"));
            },
          });
        },
      });
      rejected = $route({
        path: "/rejected",
        handler: ({ reply }) => {
          reply.body = new ReadableStream({
            async pull() {
              throw new AlephaError("render crashed");
            },
          });
        },
      });
    }

    const hostname = await start(App);
    for (const path of ["/sync", "/rejected"]) {
      const res = await fetch(`${hostname}${path}`, { headers });
      expect(res.status).toBe(500);
      expect(await res.text()).toBe("Internal Server Error");
    }
  });

  it("answers 500 when an $sse handler throws at once", async () => {
    class App {
      failing = $sse({
        path: "/failing-first",
        schema: { data: z.object({ value: z.text() }) },
        handler: async () => {
          throw new AlephaError("handler failed");
        },
      });
    }

    await start(App);
    const res = await alepha.inject(App).failing.fetch();
    expect(res.status).toBe(500);
  });

  it("breaks the connection when the stream fails later, and stays up", async () => {
    class App {
      broken = $route({
        path: "/broken",
        handler: ({ reply }) => {
          let pulls = 0;
          reply.body = new ReadableStream({
            async pull(controller) {
              if (pulls++ === 0) {
                controller.enqueue(new TextEncoder().encode("first chunk"));
                return;
              }
              await new Promise((resolve) => setTimeout(resolve, 20));
              controller.error(new AlephaError("render crashed"));
            },
          });
        },
      });
      ok = $route({ path: "/ok", handler: () => "ok" });
    }

    const hostname = await start(App);
    const outcome = await fetch(`${hostname}/broken`, {
      headers,
      signal: AbortSignal.timeout(3000),
    })
      .then((res) => res.text())
      .then((text) => `completed: ${text}`)
      .catch((error: Error) =>
        error.name === "TimeoutError" ? "hung" : "failed",
      );
    expect(outcome).toBe("failed");
    expect((await fetch(`${hostname}/ok`)).status).toBe(200);
  });

  it("sends a stream whose first chunk is slow, every chunk in order", async () => {
    class App {
      late = $route({
        path: "/late",
        handler: ({ reply }) => {
          let pulls = 0;
          reply.body = new ReadableStream({
            async pull(controller) {
              await new Promise((resolve) => setTimeout(resolve, 30));
              if (pulls++ < 3) {
                controller.enqueue(new TextEncoder().encode(`chunk ${pulls};`));
              } else {
                controller.close();
              }
            },
          });
        },
      });
      empty = $route({
        path: "/empty",
        handler: ({ reply }) => {
          reply.body = new ReadableStream({
            pull: (controller) => controller.close(),
          });
        },
      });
    }

    const hostname = await start(App);
    const late = await fetch(`${hostname}/late`, { headers });
    expect(late.status).toBe(200);
    expect(await late.text()).toBe("chunk 1;chunk 2;chunk 3;");
    const empty = await fetch(`${hostname}/empty`, { headers });
    expect(empty.status).toBe(200);
    expect(await empty.text()).toBe("");
  });
});
