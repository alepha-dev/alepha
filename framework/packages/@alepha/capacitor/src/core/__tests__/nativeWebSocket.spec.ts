import { Alepha, z } from "alepha";
import { $issuer, $secure } from "alepha/security";
import { ServerProvider } from "alepha/server";
import {
  $channel,
  $websocket,
  AlephaWebSocket,
  WebSocketChannelConnection,
  WebSocketClient,
  type WebSocketTarget,
} from "alepha/websocket";
import { afterEach, describe, expect, it } from "vitest";

import {
  CapacitorConfigProvider,
  MemoryCapacitorConfigProvider,
  NativeSession,
  NativeWebSocketConnection,
} from "../index.ts";

const chat = {
  path: "/ws/chat",
  schema: {
    in: z.object({ userId: z.text() }),
    out: z.object({ type: z.text() }),
  },
};

class Api {
  issuer = $issuer({
    secret: "a-native-websocket-secret",
    roles: [{ name: "user", default: true, permissions: [{ name: "*" }] }],
  });

  channel = $channel(chat);

  socket = $websocket({
    channel: this.channel,
    use: [$secure()],
    handler: async ({ userId, reply }) => {
      await reply({ message: { userId: userId ?? "" } });
    },
  });
}

class App {
  channel = $channel(chat);
}

/**
 * Stands in for the session: only its access token matters here.
 */
class FakeSession extends NativeSession {
  public token?: string;

  public override async accessToken(): Promise<string | undefined> {
    return this.token;
  }
}

/**
 * Records what each connect asked for.
 */
class ProbedConnection extends NativeWebSocketConnection<any, any> {
  public static targets: WebSocketTarget[] = [];

  protected override async target(url: string): Promise<WebSocketTarget> {
    const target = await super.target(url);
    ProbedConnection.targets.push(target);
    return target;
  }
}

const containers: Alepha[] = [];

afterEach(async () => {
  await Promise.all(containers.splice(0).map((it) => it.stop()));
  ProbedConnection.targets = [];
});

const startApi = async () => {
  const api = Alepha.create({ env: { LOG_LEVEL: "error" } });
  const { issuer } = api.inject(Api);
  api.with(AlephaWebSocket);
  containers.push(api);
  await api.start();
  const { access_token } = await issuer.createToken({ id: "ada" });
  return {
    hostname: api.inject(ServerProvider).hostname,
    token: access_token,
  };
};

const startApp = async (apiUrl: string, token?: string) => {
  const app = Alepha.create({
    env: {
      LOG_LEVEL: "silent",
      // What the page's own origin gives inside a WebView.
      WEBSOCKET_URL: "ws://localhost:4173",
    },
  })
    .with({
      provide: CapacitorConfigProvider,
      use: MemoryCapacitorConfigProvider,
    })
    .with({ provide: NativeSession, use: FakeSession })
    .with({ provide: WebSocketChannelConnection, use: ProbedConnection });
  containers.push(app);
  app.inject(MemoryCapacitorConfigProvider).config = {
    variant: "production",
    appId: "dev.alepha.mobile",
    scheme: "mobile",
    mode: "bundled",
    apiUrl,
    env: {},
  };
  app.inject(FakeSession).token = token;
  const { channel } = app.inject(App);
  const client = app.inject(WebSocketClient);
  await app.start();
  return { channel, client };
};

describe("NativeWebSocketConnection", () => {
  it("connects to the API as the session's user", async () => {
    const { hostname, token } = await startApi();
    const { channel, client } = await startApp(hostname, token);

    const received: string[] = [];
    client.subscribe("general", channel, ({ userId }) => received.push(userId));
    await client.send("general", channel, { type: "who" });

    await expect.poll(() => received).toEqual(["ada"]);
    const [target] = ProbedConnection.targets;
    expect(target.url).toBe(
      `${hostname.replace("http", "ws")}/ws/chat?roomId=general`,
    );
    expect(target.url).not.toContain(token);
    client.disconnectAll();
  });

  it("keeps no port of the page's own origin", async () => {
    const { channel, client } = await startApp("https://api.example.app");

    client.subscribe("general", channel, () => {}, { autoReconnect: false });

    await expect
      .poll(() => ProbedConnection.targets)
      .toEqual([
        {
          url: "wss://api.example.app/ws/chat?roomId=general",
          protocols: undefined,
        },
      ]);
    client.disconnectAll();
  });

  it("gives no token to another host", async () => {
    const { channel, client } = await startApp("https://api.example.app", "t");

    client.subscribe("general", channel, () => {}, {
      url: "ws://127.0.0.1:9/ws/chat",
      autoReconnect: false,
    });

    await expect
      .poll(() => ProbedConnection.targets)
      .toEqual([{ url: "ws://127.0.0.1:9/ws/chat?roomId=general" }]);
    client.disconnectAll();
  });
});
