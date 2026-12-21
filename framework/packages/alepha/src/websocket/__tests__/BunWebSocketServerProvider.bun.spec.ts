import { afterEach, describe, expect, it } from "bun:test";
import { request } from "node:http";
import { connect as netConnect } from "node:net";

import { $hook, Alepha, z } from "alepha";
import { ServerProvider } from "alepha/server";
import { $proxy } from "alepha/server/proxy";

import {
  $channel,
  $room,
  $websocket,
  AlephaWebSocket,
  BunWebSocketServerProvider,
  WebSocketServerProvider,
} from "../index.ts";

// ---------------------------------------------------------------------------------------------------------------------

const msgSchema = z.object({ content: z.text() });

const wsUrlOf = (alepha: Alepha, path: string): string =>
  `${alepha.inject(ServerProvider).hostname.replace("http://", "ws://")}${path}`;

const connectQueued = (
  url: string,
  options?: { headers?: Record<string, string> },
): Promise<{ ws: WebSocket; nextMessage: () => Promise<any> }> =>
  new Promise((resolve, reject) => {
    const queue: any[] = [];
    const waiters: Array<(msg: any) => void> = [];
    const ws = options?.headers
      ? new (WebSocket as any)(url, { headers: options.headers })
      : new WebSocket(url);
    ws.addEventListener("message", (event: MessageEvent) => {
      const parsed = JSON.parse(String(event.data));
      const waiter = waiters.shift();
      if (waiter) {
        waiter(parsed);
      } else {
        queue.push(parsed);
      }
    });
    const next = () => {
      if (queue.length > 0) {
        return Promise.resolve(queue.shift());
      }
      return new Promise<any>((res, rej) => {
        const timer = setTimeout(
          () => rej(new Error("Timed out waiting for WebSocket message")),
          3000,
        );
        waiters.push((msg) => {
          clearTimeout(timer);
          res(msg);
        });
      });
    };
    ws.addEventListener("open", () => resolve({ ws, nextMessage: next }), {
      once: true,
    });
    ws.addEventListener("error", (err: Event) => reject(err), { once: true });
  });

const nextClose = (ws: WebSocket): Promise<{ code: number; reason: string }> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Timed out waiting for WebSocket close")),
      3000,
    );
    ws.addEventListener(
      "close",
      (event) => {
        clearTimeout(timer);
        resolve({ code: event.code, reason: event.reason });
      },
      { once: true },
    );
  });

const rawUpgradeStatus = (
  baseUrl: string,
  path: string,
  headers: Record<string, string> = {},
): Promise<number | undefined> => {
  const url = new URL(`${baseUrl}${path}`);
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: url.hostname,
      port: url.port,
      path: `${url.pathname}${url.search}`,
      headers: {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
        ...headers,
      },
    });
    req.on("response", (res) => resolve(res.statusCode));
    req.on("upgrade", (res) => resolve(res.statusCode));
    req.on("error", reject);
    req.end();
  });
};

const connectRaw = (
  baseUrl: string,
  path: string,
): Promise<{
  closeFrame: Promise<{ code: number; reason: string }>;
}> => {
  const url = new URL(`${baseUrl}${path}`);
  return new Promise((resolve, reject) => {
    const socket = netConnect(Number(url.port), url.hostname, () => {
      socket.write(
        `GET ${url.pathname}${url.search} HTTP/1.1\r\n` +
          `Host: ${url.host}\r\n` +
          "Upgrade: websocket\r\n" +
          "Connection: Upgrade\r\n" +
          "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
          "Sec-WebSocket-Version: 13\r\n\r\n",
      );
    });

    let upgraded = false;
    let buf: Buffer = Buffer.alloc(0);
    let resolveFrame!: (frame: { code: number; reason: string }) => void;
    let rejectFrame!: (err: Error) => void;
    let frameTimer: ReturnType<typeof setTimeout> | undefined;

    const closeFrame = new Promise<{ code: number; reason: string }>(
      (res, rej) => {
        resolveFrame = res;
        rejectFrame = rej;
      },
    );

    const tryParseFrame = () => {
      if (buf.length < 2) return;
      const opcode = buf[0] & 0x0f;
      const len = buf[1] & 0x7f;
      if (opcode !== 0x8 || buf.length < 2 + len) return;
      if (frameTimer) clearTimeout(frameTimer);
      const code = len >= 2 ? buf.readUInt16BE(2) : 1005;
      const reason = len > 2 ? buf.subarray(4, 2 + len).toString("utf8") : "";
      socket.destroy();
      resolveFrame({ code, reason });
    };

    socket.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      if (!upgraded) {
        const headerEnd = buf.indexOf("\r\n\r\n");
        if (headerEnd === -1) return;
        const statusLine = buf.subarray(0, headerEnd).toString("utf8");
        if (!statusLine.startsWith("HTTP/1.1 101")) {
          socket.destroy();
          reject(new Error(`Expected 101 upgrade, got: ${statusLine}`));
          return;
        }
        upgraded = true;
        buf = buf.subarray(headerEnd + 4);
        frameTimer = setTimeout(() => {
          socket.destroy();
          rejectFrame(new Error("Timed out waiting for WebSocket close frame"));
        }, 3000);
        resolve({ closeFrame });
      }
      tryParseFrame();
    });

    socket.on("error", (err) => {
      if (frameTimer) clearTimeout(frameTimer);
      if (!upgraded) {
        reject(err);
      } else {
        rejectFrame(err);
      }
    });
  });
};

// ---------------------------------------------------------------------------------------------------------------------

describe("BunWebSocketServerProvider", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop().catch(() => {});
    alepha = undefined;
  });

  it("selects BunWebSocketServerProvider under Bun", async () => {
    alepha = Alepha.create({ env: { NODE_ENV: "test" } }).with(AlephaWebSocket);
    await alepha.start();
    expect(alepha.inject(WebSocketServerProvider)).toBeInstanceOf(
      BunWebSocketServerProvider,
    );
  });

  it("handles $websocket messages, reply, emit and lifecycle hooks", async () => {
    const events: string[] = [];

    class ChatController {
      channel = $channel({
        path: "/ws/chat",
        schema: { in: msgSchema, out: msgSchema },
      });

      ws = $websocket({
        channel: this.channel,
        onConnect: ({ roomIds }) => {
          events.push(`onConnect:${roomIds.join(",")}`);
        },
        onDisconnect: ({ roomIds }) => {
          events.push(`onDisconnect:${roomIds.join(",")}`);
        },
        handler: async ({ message, reply }) => {
          await reply({ message: { content: `echo:${message.content}` } });
        },
      });

      hookConnect = $hook({
        on: "websocket:connected",
        handler: ({ path }) => {
          events.push(`hook:connect:${path}`);
        },
      });

      hookMessage = $hook({
        on: "websocket:message:received",
        handler: ({ path }) => {
          events.push(`hook:message:${path}`);
        },
      });

      hookDisconnect = $hook({
        on: "websocket:disconnected",
        handler: ({ path }) => {
          events.push(`hook:disconnect:${path}`);
        },
      });
    }

    alepha = Alepha.create({ env: { NODE_ENV: "test" } }).with(ChatController);
    await alepha.start();

    const { ws: c1, nextMessage: next1 } = await connectQueued(
      wsUrlOf(alepha, "/ws/chat?roomId=alpha"),
    );
    const { ws: c2, nextMessage: next2 } = await connectQueued(
      wsUrlOf(alepha, "/ws/chat?roomId=alpha"),
    );

    const m1 = next1();
    const m2 = next2();
    c1.send(JSON.stringify({ content: "hello" }));

    expect(await m1).toMatchObject({ content: "echo:hello" });
    expect(await m2).toMatchObject({ content: "echo:hello" });

    // Server-initiated emit with roomId
    const m3 = next2();
    await alepha.inject(ChatController).ws.emit({
      roomId: "alpha",
      message: { content: "broadcast" },
    });
    expect(await m3).toMatchObject({ content: "broadcast" });

    const closed1 = nextClose(c1);
    const closed2 = nextClose(c2);
    c1.close(1000, "done");
    c2.close(1000, "done");
    await Promise.all([closed1, closed2]);
    await Bun.sleep(50);

    expect(events).toContain("onConnect:alpha");
    expect(events).toContain("hook:connect:/ws/chat");
    expect(events).toContain("hook:message:/ws/chat");
    expect(events).toContain("onDisconnect:alpha");
    expect(events).toContain("hook:disconnect:/ws/chat");
  });

  it("handles $room state, messages, callRoom and broadcastToRoom", async () => {
    const inSchema = z.object({ count: z.integer() });
    const outSchema = z.object({ delta: z.integer() });

    class CounterController {
      channel = $channel({
        path: "/ws/counter",
        schema: { in: inSchema, out: outSchema },
      });

      room = $room({
        channel: this.channel,
        state: () => ({ count: 0 }),
        onJoin: (room, conn) => {
          room.send(conn.id, { count: room.state.count });
        },
        onMessage: (room, _conn, message) => {
          room.state.count += message.delta;
          room.broadcast({ count: room.state.count });
        },
        methods: {
          current: ({ state }) => state.count,
        },
      });
    }

    alepha = Alepha.create({ env: { NODE_ENV: "test" } }).with(
      CounterController,
    );
    await alepha.start();

    const { ws, nextMessage } = await connectQueued(
      wsUrlOf(alepha, "/ws/counter?roomId=r1"),
    );
    expect(await nextMessage()).toEqual({ count: 0 });

    const updated = nextMessage();
    ws.send(JSON.stringify({ delta: 5 }));
    expect(await updated).toEqual({ count: 5 });

    const controller = alepha.inject(CounterController);
    expect(await controller.room.call("r1", "current")).toBe(5);

    const pushed = nextMessage();
    await controller.room.broadcast("r1", { count: 99 });
    expect(await pushed).toEqual({ count: 99 });

    ws.close(1000, "bye");
    await nextClose(ws);
  });

  it("enforces authorize (custom roomId, 401 reject, 503 error) and maxConnectionsPerUser", async () => {
    class AuthController {
      channel = $channel({
        path: "/ws/auth",
        schema: { in: msgSchema, out: msgSchema },
      });

      ws = $websocket({
        channel: this.channel,
        maxConnectionsPerUser: 1,
        authorize: async ({ headers }) => {
          if (headers.authorization === "Bearer boom") {
            throw new Error("db down");
          }
          if (headers.authorization === "Bearer ok") {
            return { userId: "u1", roomId: "pinned-room" };
          }
          return undefined;
        },
        handler: async ({ roomId, reply }) => {
          await reply({ message: { content: `room:${roomId}` } });
        },
      });
    }

    alepha = Alepha.create({ env: { NODE_ENV: "test" } }).with(AuthController);
    await alepha.start();
    const baseUrl = alepha.inject(ServerProvider).hostname;

    expect(await rawUpgradeStatus(baseUrl, "/ws/auth")).toBe(401);
    expect(
      await rawUpgradeStatus(baseUrl, "/ws/auth", {
        authorization: "Bearer boom",
      }),
    ).toBe(503);

    const { ws: c1, nextMessage: next1 } = await connectQueued(
      wsUrlOf(alepha, "/ws/auth?roomId=ignored"),
      { headers: { authorization: "Bearer ok" } },
    );
    const replyPromise = next1();
    c1.send(JSON.stringify({ content: "ping" }));
    expect(await replyPromise).toMatchObject({ content: "room:pinned-room" });

    // Second socket for the same user exceeds maxConnectionsPerUser -> close 1008
    const c2 = new (WebSocket as any)(wsUrlOf(alepha, "/ws/auth"), {
      headers: { authorization: "Bearer ok" },
    }) as WebSocket;
    const close2 = await nextClose(c2);
    expect(close2.code).toBe(1008);

    c1.close(1000, "bye");
    await nextClose(c1);
  });

  it("reads a token offered as a subprotocol and never answers it", async () => {
    class TokenController {
      channel = $channel({
        path: "/ws/token",
        schema: { in: msgSchema, out: msgSchema },
      });

      ws = $websocket({
        channel: this.channel,
        authorize: ({ headers }) =>
          headers.authorization === "Bearer ok" ? { userId: "u1" } : undefined,
        handler: async ({ userId, reply }) => {
          await reply({ message: { content: `user:${userId}` } });
        },
      });
    }

    alepha = Alepha.create({ env: { NODE_ENV: "test" } }).with(TokenController);
    await alepha.start();
    const baseUrl = alepha.inject(ServerProvider).hostname;

    expect(
      await rawUpgradeStatus(baseUrl, "/ws/token", {
        "sec-websocket-protocol": "alepha, alepha.bearer.no",
      }),
    ).toBe(401);

    const ws = new WebSocket(wsUrlOf(alepha, "/ws/token"), [
      "alepha",
      "alepha.bearer.ok",
    ]);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });
    expect(ws.protocol).toBe("alepha");
    const answer = new Promise<string>((resolve) => {
      ws.addEventListener("message", (event) => resolve(String(event.data)), {
        once: true,
      });
    });
    ws.send(JSON.stringify({ content: "ping" }));
    expect(JSON.parse(await answer)).toMatchObject({ content: "user:u1" });
    ws.close();

    // What a browser checks: exactly one answer, holding no token.
    const url = new URL(baseUrl);
    const answered = await new Promise<string | string[] | undefined>(
      (resolve, reject) => {
        const req = request({
          hostname: url.hostname,
          port: url.port,
          path: "/ws/token",
          headers: {
            connection: "Upgrade",
            upgrade: "websocket",
            "sec-websocket-version": "13",
            "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
            "sec-websocket-protocol": "alepha, alepha.bearer.ok",
          },
        });
        req.on("upgrade", (res, socket) => {
          resolve(res.headers["sec-websocket-protocol"]);
          socket.destroy();
        });
        req.on("error", reject);
        req.end();
      },
    );
    expect(answered).toBe("alepha");
  });

  it("rejects invalid roomId with 1008 and canJoin denial with 403", async () => {
    class GuardedController {
      ch1 = $channel({
        path: "/ws/validated",
        schema: {
          in: msgSchema,
          out: msgSchema,
          roomId: z.string().regex(/^[a-z]+$/),
        },
      });

      ws1 = $websocket({
        channel: this.ch1,
        handler: async () => {},
      });

      ch2 = $channel({
        path: "/ws/private",
        schema: { in: msgSchema, out: msgSchema },
      });

      ws2 = $websocket({
        channel: this.ch2,
        canJoin: async ({ roomId }) => roomId === "allowed",
        handler: async () => {},
      });
    }

    alepha = Alepha.create({ env: { NODE_ENV: "test" } }).with(
      GuardedController,
    );
    await alepha.start();
    const baseUrl = alepha.inject(ServerProvider).hostname;

    const badRoom = new WebSocket(wsUrlOf(alepha, "/ws/validated?roomId=123!"));
    const badClose = await nextClose(badRoom);
    expect(badClose.code).toBe(1008);

    expect(
      await rawUpgradeStatus(baseUrl, "/ws/private?roomId=forbidden"),
    ).toBe(403);

    const { ws: okSocket } = await connectQueued(
      wsUrlOf(alepha, "/ws/private?roomId=allowed"),
    );
    okSocket.close(1000);
    await nextClose(okSocket);
  });

  it("closes active sockets with 1001 on graceful shutdown", async () => {
    let onConnected!: () => void;
    const connected = new Promise<void>((resolve) => {
      onConnected = resolve;
    });

    class App {
      ch = $channel({
        path: "/ws/shutdown",
        schema: { in: msgSchema, out: msgSchema },
      });

      ws = $websocket({
        channel: this.ch,
        onConnect: () => {
          onConnected();
        },
        handler: async () => {},
      });
    }

    alepha = Alepha.create({ env: { NODE_ENV: "test" } }).with(App);
    await alepha.start();

    // Verify the RFC 6455 close frame on the wire directly: Bun 1.3.x's
    // built-in `WebSocket` client maps incoming server close code 1001 to
    // 1000 even when the server sends 0x03e9 (1001) on the wire.
    const { closeFrame } = await connectRaw(
      alepha.inject(ServerProvider).hostname,
      "/ws/shutdown",
    );
    await connected;
    await alepha.stop();
    alepha = undefined;

    const closed = await closeFrame;
    expect(closed).toEqual({ code: 1001, reason: "Server shutting down" });
  });

  it("leaves $proxy({ websocket: true }) upgrades untouched (501 on Bun)", async () => {
    class App {
      proxy = $proxy({
        path: "/live/*",
        target: "http://127.0.0.1:9",
        websocket: true,
      });

      ch = $channel({
        path: "/ws/native",
        schema: { in: msgSchema, out: msgSchema },
      });

      ws = $websocket({
        channel: this.ch,
        handler: async ({ reply }) => {
          await reply({ message: { content: "ok" } });
        },
      });
    }

    alepha = Alepha.create({ env: { NODE_ENV: "test" } }).with(App);
    await alepha.start();
    const baseUrl = alepha.inject(ServerProvider).hostname;

    expect(await rawUpgradeStatus(baseUrl, "/live/feed")).toBe(501);

    const { ws, nextMessage } = await connectQueued(
      wsUrlOf(alepha, "/ws/native"),
    );
    const msg = nextMessage();
    ws.send(JSON.stringify({ content: "hi" }));
    expect(await msg).toMatchObject({ content: "ok" });
    ws.close(1000);
    await nextClose(ws);
  });
});
