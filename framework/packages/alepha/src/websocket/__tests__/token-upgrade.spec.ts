import { Alepha, z } from "alepha";
import { $issuer, $secure } from "alepha/security";
import { ServerProvider } from "alepha/server";
import { describe, it } from "vitest";
import WebSocket from "ws";

import { AlephaWebSocket } from "../index.ts";
import { $channel } from "../primitives/$channel.ts";
import { $room } from "../primitives/$room.ts";
import { $websocket } from "../primitives/$websocket.ts";
import { WebSocketProtocol } from "../services/WebSocketProtocol.ts";

/**
 * A client whose session is no cookie of the server's origin (a native
 * shell) can send its token in one header only: the subprotocols it offers.
 */
class App {
  issuer = $issuer({
    secret: "a-websocket-token-secret",
    roles: [{ name: "user", default: true, permissions: [{ name: "*" }] }],
  });

  channel = $channel({
    path: "/ws/token",
    schema: {
      in: z.object({ userId: z.text() }),
      out: z.object({ type: z.text() }),
    },
  });

  socket = $websocket({
    channel: this.channel,
    use: [$secure()],
    handler: async ({ userId, reply }) => {
      await reply({ message: { userId: userId ?? "" } });
    },
  });

  roomChannel = $channel({
    path: "/ws/token-room",
    schema: {
      in: z.object({ type: z.text() }),
      out: z.object({ type: z.text() }),
    },
  });

  room = $room({
    channel: this.roomChannel,
    secure: true,
    state: () => ({}),
    onMessage: () => {},
  });
}

const boot = async () => {
  const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } });
  const app = alepha.inject(App);
  alepha.with(AlephaWebSocket);
  await alepha.start();
  const host = new URL(alepha.inject(ServerProvider).hostname).host;
  const { access_token } = await app.issuer.createToken({ id: "ada" });

  /**
   * Resolves with the protocol the server answered and its first frame, or
   * the status of a refused upgrade.
   */
  const connect = (
    path: string,
    protocols: string[],
    headers: Record<string, string> = {},
  ) =>
    new Promise<{ status?: number; protocol?: string; frame?: any }>(
      (resolve) => {
        const ws = new WebSocket(`ws://${host}${path}`, protocols, { headers });
        ws.on("error", () => {});
        ws.on("unexpected-response", (_request, response) => {
          resolve({ status: response.statusCode });
        });
        ws.on("open", () => {
          if (path === "/ws/token-room") {
            resolve({ protocol: ws.protocol });
            ws.close();
            return;
          }
          ws.send(JSON.stringify({ type: "who" }));
        });
        ws.on("message", (data) => {
          resolve({
            protocol: ws.protocol,
            frame: JSON.parse((data as Buffer).toString()),
          });
          ws.close();
        });
      },
    );

  return {
    connect,
    token: access_token,
    protocol: alepha.inject(WebSocketProtocol),
  };
};

describe("a WebSocket upgrade offering its token as a subprotocol", () => {
  it("is signed in, and is not answered its token", async ({ expect }) => {
    const { connect, token, protocol } = await boot();

    const result = await connect("/ws/token", protocol.offer(token));

    expect(result.frame).toMatchObject({ userId: "ada" });
    expect(result.protocol).toBe("alepha");
  });

  it("is signed in to a secure $room too", async ({ expect }) => {
    const { connect, token, protocol } = await boot();

    expect(await connect("/ws/token-room", protocol.offer(token))).toEqual({
      protocol: "alepha",
    });
  });

  it("is refused with a token that is not valid", async ({ expect }) => {
    const { connect, token, protocol } = await boot();
    const offered = protocol.offer(`${token}x`);

    expect(await connect("/ws/token", offered)).toEqual({ status: 401 });
    expect(await connect("/ws/token-room", offered)).toEqual({ status: 401 });
    expect(await connect("/ws/token", ["alepha"])).toEqual({ status: 401 });
  });

  it("does not replace an Authorization header", async ({ expect }) => {
    const { connect, token, protocol } = await boot();

    expect(
      await connect("/ws/token", protocol.offer(token), {
        authorization: "Bearer nothing",
      }),
    ).toEqual({ status: 401 });
  });
});

describe("WebSocketProtocol#answer", () => {
  const protocol = new WebSocketProtocol();

  it("answers the client's own protocol when it is not ours", ({ expect }) => {
    expect(protocol.answer("graphql-ws, other")).toBe("graphql-ws");
    expect(protocol.answer(undefined)).toBeUndefined();
  });

  it("never answers a token", ({ expect }) => {
    expect(protocol.answer("alepha.bearer.abc")).toBeUndefined();
    expect(protocol.answer("alepha.bearer.abc, alepha")).toBe("alepha");
  });
});
