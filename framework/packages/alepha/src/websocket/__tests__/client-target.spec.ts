import { Alepha, z } from "alepha";
import { describe, expect, it } from "vitest";
import { type WebSocket as ServerSocket, WebSocketServer } from "ws";

import type { WebSocketTarget } from "../interfaces/WebSocketTarget.ts";
import { $channel } from "../primitives/$channel.ts";
import {
  WebSocketChannelConnection,
  WebSocketClient,
} from "../services/WebSocketClient.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A connection whose target takes a moment to know, as one that refreshes a
 * token does.
 */
class SlowConnection extends WebSocketChannelConnection<any, any> {
  public static asked = 0;
  public static failures = 0;

  protected override async target(url: string): Promise<WebSocketTarget> {
    const count = ++SlowConnection.asked;
    await sleep(50);
    if (SlowConnection.failures > 0) {
      SlowConnection.failures--;
      throw new Error("no token yet");
    }
    return { url, protocols: ["alepha", `alepha.bearer.t${count}`] };
  }
}

class Channels {
  chat = $channel({
    path: "/ws/chat",
    schema: {
      in: z.object({ text: z.string() }),
      out: z.object({ text: z.string() }),
    },
  });
}

const boot = async () => {
  SlowConnection.asked = 0;
  SlowConnection.failures = 0;
  const offered: string[] = [];
  const sockets: ServerSocket[] = [];
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise((resolve) => server.once("listening", resolve));
  server.on("connection", (ws, request) => {
    sockets.push(ws);
    offered.push(request.headers["sec-websocket-protocol"] ?? "");
  });
  const alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } }).with({
    provide: WebSocketChannelConnection,
    use: SlowConnection,
  });
  const channels = alepha.inject(Channels);
  const client = alepha.inject(WebSocketClient);
  await alepha.start();
  const port = (server.address() as { port: number }).port;
  const subscribe = (room: string) =>
    client.subscribe(room, channels.chat, () => {}, {
      url: `ws://127.0.0.1:${port}/ws/chat`,
      reconnectInterval: 50,
    });
  const stop = async () => {
    await alepha.stop();
    for (const ws of sockets) ws.terminate();
    await new Promise((resolve) => server.close(resolve));
  };
  return { subscribe, offered, sockets, stop };
};

describe("WebSocketChannelConnection#target", () => {
  it("is asked again at every connect", async () => {
    const { subscribe, offered, sockets, stop } = await boot();
    const unsubscribe = subscribe("a");
    await expect.poll(() => offered.length, { timeout: 5000 }).toBe(1);
    sockets[0].terminate();
    await expect.poll(() => offered.length, { timeout: 5000 }).toBe(2);

    expect(offered).toEqual([
      "alepha, alepha.bearer.t1",
      "alepha, alepha.bearer.t2",
    ]);
    unsubscribe();
    await stop();
  });

  it("opens no socket for a subscriber who left while it was pending", async () => {
    const { subscribe, offered, stop } = await boot();
    subscribe("a")();
    await sleep(200);

    expect(SlowConnection.asked).toBe(1);
    expect(offered).toEqual([]);
    await stop();
  });

  it("opens one socket when it was replaced while pending", async () => {
    const { subscribe, offered, stop } = await boot();
    subscribe("a")();
    const unsubscribe = subscribe("a");
    await expect
      .poll(() => offered.length, { timeout: 5000 })
      .toBeGreaterThan(0);
    // Long enough for the replaced one to open too, were it to.
    await sleep(100);

    expect(offered).toEqual(["alepha, alepha.bearer.t2"]);
    unsubscribe();
    await stop();
  });

  it("retries when it fails", async () => {
    const { subscribe, offered, stop } = await boot();
    SlowConnection.failures = 1;
    const unsubscribe = subscribe("a");
    await expect.poll(() => offered.length, { timeout: 5000 }).toBe(1);

    expect(offered).toEqual(["alepha, alepha.bearer.t2"]);
    unsubscribe();
    await stop();
  });
});
