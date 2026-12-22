import { afterEach, describe, expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { $hook, Alepha, z } from "alepha";
import { $rateLimit } from "alepha/rate-limit";

import { $action, $route, AlephaServer, ServerProvider } from "../index.ts";
import { BunHttpServerProvider } from "../providers/BunHttpServerProvider.ts";

// -------------------------------------------------------------------------------------------------------------------

describe("BunHttpServerProvider", () => {
  let alepha: Alepha;

  afterEach(async () => {
    await alepha?.stop().catch(() => {});
  });

  it("should start and stop cleanly", async () => {
    alepha = Alepha.create({ env: { NODE_ENV: "test" } });
    alepha.with(AlephaServer);
    await alepha.start();

    const server = alepha.inject(ServerProvider);
    expect(server.hostname).toContain("http://");

    await alepha.stop();
  });

  it("should handle $route requests", async () => {
    class App {
      hello = $route({
        path: "/hello",
        handler: () => "OK",
      });
    }

    alepha = Alepha.create({ env: { NODE_ENV: "test" } });
    await alepha.with(App).start();

    const server = alepha.inject(ServerProvider);
    const response = await fetch(`${server.hostname}/hello`);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("OK");
  });

  it("should handle $action GET with JSON response", async () => {
    class App {
      hello = $action({
        method: "GET",
        path: "/hello",
        schema: {
          response: z.object({ message: z.text() }),
        },
        handler: async () => {
          return { message: "Hello from Bun!" };
        },
      });
    }

    alepha = Alepha.create({ env: { NODE_ENV: "test" } });
    await alepha.with(App).start();

    const server = alepha.inject(ServerProvider);
    // $action routes are prefixed with /api by default
    const response = await fetch(`${server.hostname}/api/hello`);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data).toEqual({ message: "Hello from Bun!" });
  });

  it("should return 404 for unknown routes", async () => {
    alepha = Alepha.create({ env: { NODE_ENV: "test" } });
    alepha.with(AlephaServer);
    await alepha.start();

    const server = alepha.inject(ServerProvider);
    const response = await fetch(`${server.hostname}/not-found`);

    expect(response.status).toBe(404);
  });

  it("should handle $action POST with JSON body", async () => {
    class App {
      echo = $action({
        method: "POST",
        path: "/echo",
        schema: {
          body: z.object({ input: z.text() }),
          response: z.object({ output: z.text() }),
        },
        handler: async ({ body }) => {
          return { output: body.input };
        },
      });
    }

    alepha = Alepha.create({ env: { NODE_ENV: "test" } });
    await alepha.with(App).start();

    const server = alepha.inject(ServerProvider);
    const response = await fetch(`${server.hostname}/api/echo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input: "test" }),
    });
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data).toEqual({ output: "test" });
  });

  it("should use random port in test mode", async () => {
    alepha = Alepha.create({
      env: { NODE_ENV: "test", SERVER_PORT: 3000 },
    });
    alepha.with(AlephaServer);
    await alepha.start();

    const server = alepha.inject(ServerProvider);
    // Should pick a random port, not 3000
    expect(server.hostname).not.toContain(":3000");
  });

  it("should handle path params", async () => {
    class App {
      getUser = $action({
        method: "GET",
        path: "/users/:id",
        schema: {
          params: z.object({ id: z.text() }),
          response: z.object({ id: z.text() }),
        },
        handler: async ({ params }) => {
          return { id: params.id };
        },
      });
    }

    alepha = Alepha.create({ env: { NODE_ENV: "test" } });
    await alepha.with(App).start();

    const server = alepha.inject(ServerProvider);
    const response = await fetch(`${server.hostname}/api/users/42`);
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data).toEqual({ id: "42" });
  });

  /**
   * The Bun half of `ServerProvider-binaryBody.spec.ts`: Bun writes through
   * `handleWebRequest`, not `handleNodeRequest`, so the Node round-trips say
   * nothing about it. A non-Buffer binary body used to go out as `{}` (an
   * `ArrayBuffer`) or as a JSON object of indices (a `Uint8Array`).
   */
  describe("binary bodies", () => {
    class BinaryApp {
      arrayBuffer = $route({
        path: "/array-buffer",
        handler: ({ reply }) => {
          reply.body = new TextEncoder().encode("hello").buffer;
        },
      });

      uint8Array = $route({
        path: "/uint8-array",
        handler: ({ reply }) => {
          reply.body = new TextEncoder().encode("hello");
        },
      });

      subarray = $route({
        path: "/subarray",
        handler: ({ reply }) => {
          reply.body = new TextEncoder().encode("[hello]").subarray(1, 6);
        },
      });

      dataView = $route({
        path: "/data-view",
        handler: ({ reply }) => {
          reply.body = new DataView(
            new TextEncoder().encode("[hello]").buffer,
            1,
            5,
          );
        },
      });

      hookSubarray = $route({
        path: "/hook-subarray",
        handler: () => "replaced by the hook",
      });

      /**
       * Sets the body after `serializeResponse` ran, so it reaches the
       * provider as it is. See the Node spec for why the type changes too.
       */
      onSend = $hook({
        on: "server:response:before",
        handler: ({ request }) => {
          if (request.url.pathname === "/hook-subarray") {
            request.reply.headers["content-type"] = "application/octet-stream";
            request.reply.body = new TextEncoder()
              .encode("[hello]")
              .subarray(1, 6);
          }
        },
      });
    }

    for (const path of ["/array-buffer", "/uint8-array"]) {
      it(`should send the bytes of ${path}, as application/octet-stream`, async () => {
        alepha = Alepha.create({ env: { NODE_ENV: "test" } });
        await alepha.with(BinaryApp).start();

        const server = alepha.inject(ServerProvider);
        const response = await fetch(`${server.hostname}${path}`);

        expect(response.status).toBe(200);
        expect(await response.text()).toBe("hello");
        expect(response.headers.get("content-type")).toBe(
          "application/octet-stream",
        );
      });
    }

    for (const path of ["/subarray", "/data-view", "/hook-subarray"]) {
      it(`should send only the viewed bytes of ${path}`, async () => {
        alepha = Alepha.create({ env: { NODE_ENV: "test" } });
        await alepha.with(BinaryApp).start();

        const server = alepha.inject(ServerProvider);
        const response = await fetch(`${server.hostname}${path}`);

        expect(response.status).toBe(200);
        expect(await response.text()).toBe("hello");
      });
    }
  });

  describe("request.ip without a proxy header", () => {
    class App {
      ip = $action({
        method: "GET",
        path: "/ip",
        schema: { response: z.object({ ip: z.text().optional() }) },
        handler: ({ ip }) => ({ ip }),
      });
    }

    const ipOver = async (client: string, host: string) => {
      alepha = Alepha.create({ env: { NODE_ENV: "test", SERVER_HOST: host } });
      await alepha.with(App).start();
      const { port } = new URL(alepha.inject(ServerProvider).hostname);
      const response = await fetch(`http://${client}:${port}/api/ip`);
      return ((await response.json()) as { ip?: string }).ip;
    };

    it("answers the socket address", async () => {
      expect(await ipOver("127.0.0.1", "127.0.0.1")).toBe("127.0.0.1");
    });

    it("answers an IPv4 client of a dual-stack listener as Node does", async () => {
      const node = createServer((req, res) =>
        res.end(req.socket.remoteAddress),
      );
      await new Promise<void>((resolve) => node.listen(0, "::", resolve));
      const { port } = node.address() as AddressInfo;
      const onNode = await (await fetch(`http://127.0.0.1:${port}/`)).text();
      node.close();

      expect(await ipOver("127.0.0.1", "::")).toBe(onNode);
    });

    it("keys $rateLimit on the client, not on one bucket for everybody", async () => {
      class Limited {
        limiter = $rateLimit({ name: "bun:ip", limit: 1, window: 60_000 });
        hit = $action({
          method: "GET",
          path: "/hit",
          use: [this.limiter.middleware()],
          handler: () => "ok",
        });
      }

      alepha = Alepha.create({
        env: { NODE_ENV: "test", SERVER_HOST: "0.0.0.0" },
      });
      await alepha.with(Limited).start();
      const { port } = new URL(alepha.inject(ServerProvider).hostname);
      const hit = async () =>
        (await fetch(`http://127.0.0.1:${port}/api/hit`)).status;
      const limiter = alepha.inject(Limited).limiter;

      expect((await limiter.consume("ip:unknown")).allowed).toBe(true);
      expect(await hit()).toBe(200);
      expect(await hit()).toBe(429);
      expect((await limiter.consume("ip:127.0.0.1")).allowed).toBe(false);
      expect((await limiter.consume("ip:127.0.0.2")).allowed).toBe(true);
    });
  });

  describe("idle timeout", () => {
    const SILENCE = 9_000;
    const wait = (ms: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, ms));

    /**
     * A second, where Bun closes within four: every silence below outlasts it.
     */
    class ImpatientServer extends BunHttpServerProvider {
      protected override readonly idleTimeout = 1;
    }

    class App {
      quick = $route({ path: "/quick", handler: () => "quick" });

      slow = $route({
        path: "/slow",
        handler: async () => {
          await wait(SILENCE);
          return "slow";
        },
      });

      stream = $route({
        path: "/stream",
        handler: ({ reply }) => {
          reply.headers["content-type"] = "text/event-stream";
          reply.body = new ReadableStream({
            start: async (controller) => {
              controller.enqueue(new TextEncoder().encode("data: first\n\n"));
              await wait(SILENCE);
              controller.enqueue(new TextEncoder().encode("data: last\n\n"));
              controller.close();
            },
          });
        },
      });

      upload = $action({
        method: "POST",
        path: "/upload",
        schema: {
          body: z.object({ input: z.text() }),
          response: z.object({ output: z.text() }),
        },
        handler: ({ body }) => ({ output: body.input }),
      });
    }

    /**
     * Send the parts, `SILENCE` apart, and read until the server closes the
     * connection, or `giveUp` ms after the last part.
     */
    const talk = async (port: number, parts: string[], giveUp: number) => {
      let received = "";
      let closed = false;
      const socket = connect(port, "127.0.0.1");
      socket.on("data", (chunk) => {
        received += chunk;
      });
      socket.on("error", () => {});
      const end = new Promise<void>((resolve) =>
        socket.on("close", () => {
          closed = true;
          resolve();
        }),
      );
      for (const [index, part] of parts.entries()) {
        if (index > 0) await wait(SILENCE);
        socket.write(part);
      }
      await Promise.race([end, wait(giveUp)]);
      const result = { received, closed };
      socket.destroy();
      return result;
    };

    it("never cuts a request being worked on, and closes the connection once it is idle", async () => {
      alepha = Alepha.create({
        env: { NODE_ENV: "test", SERVER_HOST: "127.0.0.1" },
      });
      alepha.with({ provide: ServerProvider, use: ImpatientServer });
      await alepha.with(App).start();
      const port = Number(new URL(alepha.inject(ServerProvider).hostname).port);
      const get = (path: string) =>
        talk(port, [`GET ${path} HTTP/1.1\r\nhost: x\r\n\r\n`], 25_000);

      const json = JSON.stringify({ input: "paused" });
      const [quick, slow, stream, upload] = await Promise.all([
        get("/quick"),
        get("/slow"),
        get("/stream"),
        talk(
          port,
          [
            `POST /api/upload HTTP/1.1\r\nhost: x\r\ncontent-type: application/json\r\ncontent-length: ${json.length}\r\n\r\n${json.slice(0, 5)}`,
            json.slice(5),
          ],
          16_000,
        ),
      ]);

      expect(quick.received).toEndWith("quick");
      expect(slow.received).toEndWith("slow");
      expect(stream.received).toContain("data: first");
      expect(stream.received).toContain("data: last");
      expect(upload.received).toEndWith('{"output":"paused"}');
      expect(
        [quick, slow, stream, upload].map((answer) => answer.closed),
      ).toEqual([true, true, true, true]);
    }, 40_000);
  });

  it("puts an IPv6 host between brackets in its hostname", async () => {
    class App {
      hello = $route({ path: "/hello", handler: () => "hi" });
    }
    alepha = Alepha.create({
      env: { NODE_ENV: "test", SERVER_HOST: "::", SERVER_PORT: 0 },
    });
    alepha.with(App);
    const server = alepha.inject(ServerProvider);
    expect(server.hostname).toBe("http://[::]:0");

    await alepha.start();
    const { hostname, port } = new URL(server.hostname);
    expect(hostname).toBe("[::]");
    const response = await fetch(`http://127.0.0.1:${port}/hello`);
    expect(await response.text()).toBe("hi");
  });

  it("serves HTTPS with the certificate its tls() hook gives", async () => {
    const dir = mkdtempSync(join(tmpdir(), "alepha-bun-tls-"));
    try {
      execFileSync(
        "openssl",
        [
          "req",
          "-x509",
          "-newkey",
          "rsa:2048",
          "-nodes",
          "-days",
          "1",
          "-subj",
          "/CN=localhost",
          "-addext",
          "subjectAltName=DNS:localhost",
          "-keyout",
          join(dir, "key.pem"),
          "-out",
          join(dir, "cert.pem"),
        ],
        { stdio: "ignore" },
      );
      const cert = readFileSync(join(dir, "cert.pem"), "utf8");
      const key = readFileSync(join(dir, "key.pem"), "utf8");
      class TlsServer extends BunHttpServerProvider {
        protected override tls() {
          return { cert, key };
        }
      }
      class App {
        hello = $route({ path: "/hello", handler: () => "secure" });
      }
      alepha = Alepha.create({ env: { NODE_ENV: "test" } });
      alepha.with({ provide: ServerProvider, use: TlsServer });
      await alepha.with(App).start();

      const server = alepha.inject(ServerProvider);
      expect(server.hostname).toStartWith("https://");
      const url = server.hostname.replace(/\/\/[^:]+:/, "//localhost:");
      const response = await fetch(`${url}/hello`, { tls: { ca: cert } });
      expect(await response.text()).toBe("secure");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
