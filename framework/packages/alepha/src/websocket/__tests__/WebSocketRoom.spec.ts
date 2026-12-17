import {
  Alepha,
  RuntimeRulesProvider,
  RuntimeViolationRecorder,
  z,
} from "alepha";
import { describe, it } from "vitest";

import { WebSocketRoom } from "../providers/WebSocketRoom.ts";

/**
 * Minimal hibernation-socket fake, mirroring the shape of a Cloudflare
 * WebSocket accepted via `ctx.acceptWebSocket()`.
 */
class FakeWs {
  public sent: string[] = [];

  protected attachment: any;

  constructor(attachment: any) {
    this.attachment = attachment;
  }

  serializeAttachment(a: any) {
    this.attachment = a;
  }

  deserializeAttachment() {
    return this.attachment;
  }

  send(data: string) {
    this.sent.push(data);
  }
}

describe("WebSocketRoom", () => {
  describe("broadcastLocal", () => {
    it("sends to every socket, skipping exceptConnectionIds", ({ expect }) => {
      const a = new FakeWs({ connectionId: "a" });
      const b = new FakeWs({ connectionId: "b" });
      const c = new FakeWs({ connectionId: "c" });
      const ctx = { acceptWebSocket: () => {}, getWebSockets: () => [a, b, c] };
      const room = new WebSocketRoom(ctx, {});

      (room as any).broadcastLocal({ type: "hi" }, new Set(["b"]));

      expect(a.sent).toEqual([JSON.stringify({ type: "hi" })]);
      expect(b.sent).toEqual([]);
      expect(c.sent).toEqual([JSON.stringify({ type: "hi" })]);
    });

    it("sends string messages as-is, without re-serializing", ({ expect }) => {
      const a = new FakeWs({ connectionId: "a" });
      const ctx = { acceptWebSocket: () => {}, getWebSockets: () => [a] };
      const room = new WebSocketRoom(ctx, {});

      (room as any).broadcastLocal("raw-string-payload", new Set());

      expect(a.sent).toEqual(["raw-string-payload"]);
    });

    it("swallows send errors from closing sockets and keeps broadcasting", ({
      expect,
    }) => {
      const broken = new FakeWs({ connectionId: "broken" });
      broken.send = () => {
        throw new Error("socket closed");
      };
      const ok = new FakeWs({ connectionId: "ok" });
      const ctx = {
        acceptWebSocket: () => {},
        getWebSockets: () => [broken, ok],
      };
      const room = new WebSocketRoom(ctx, {});

      (room as any).broadcastLocal({ type: "hi" }, new Set());

      expect(ok.sent).toEqual([JSON.stringify({ type: "hi" })]);
    });
  });

  describe("broadcast", () => {
    it("fans out to non-excepted sockets via the public RPC", async ({
      expect,
    }) => {
      const a = new FakeWs({ connectionId: "a" });
      const b = new FakeWs({ connectionId: "b" });
      const ctx = { acceptWebSocket: () => {}, getWebSockets: () => [a, b] };
      const room = new WebSocketRoom(ctx, {});

      await room.broadcast({ type: "hi" }, { exceptConnectionIds: ["b"] });

      expect(a.sent).toEqual([JSON.stringify({ type: "hi" })]);
      expect(b.sent).toEqual([]);
    });
  });

  describe("exceptUserIds", () => {
    /**
     * Every socket's attachment carries its user, and Node honours
     * `exceptUserIds`; on Cloudflare the option was dropped silently, so the
     * excluded user's sockets got the message.
     */
    const sockets = () => ({
      u1a: new FakeWs({ connectionId: "u1a", userId: "u1", roomId: "r" }),
      u1b: new FakeWs({ connectionId: "u1b", userId: "u1", roomId: "r" }),
      u2: new FakeWs({ connectionId: "u2", userId: "u2", roomId: "r" }),
      anon: new FakeWs({ connectionId: "anon", roomId: "r" }),
    });

    it("skips every socket of an excluded user on the broadcast RPC", async ({
      expect,
    }) => {
      const s = sockets();
      const ctx = {
        acceptWebSocket: () => {},
        getWebSockets: () => Object.values(s),
      };
      const room = new WebSocketRoom(ctx, {});

      await room.broadcast("m", { exceptUserIds: ["u1"] });

      expect(s.u1a.sent).toEqual([]);
      expect(s.u1b.sent).toEqual([]);
      expect(s.u2.sent).toEqual(["m"]);
      expect(s.anon.sent).toEqual(["m"]);
    });

    it("skips them on reply too", async ({ expect }) => {
      const s = sockets();
      const ctx = {
        acceptWebSocket: () => {},
        getWebSockets: () => Object.values(s),
      };
      const room = new WebSocketRoom(ctx, {});
      const endpoint = {
        channel: { options: { schema: { out: z.object({ t: z.text() }) } } },
        handler: async ({ reply }: any) => {
          await reply({ message: "m", exceptUserIds: ["u1"] });
        },
      };
      const probe = room as any;
      probe.withEndpoint = async (_path: string, fn: any) => fn(endpoint);
      probe.getAlepha = () => Alepha.create();

      await probe.handleRawMessage(
        s.u2,
        { connectionId: "u2", userId: "u2", roomId: "r", channelPath: "/ws" },
        JSON.stringify({ t: "x" }),
      );

      expect(s.u1a.sent).toEqual([]);
      expect(s.u1b.sent).toEqual([]);
      expect(s.u2.sent).toEqual(["m"]);
    });
  });

  describe("D1 session", () => {
    /**
     * A frame carries no bookmark: a handler acting on a row written moments
     * before (a command the client was just told about) read a replica that
     * did not have it yet. Each frame runs in a context of its own, anchored
     * on the primary.
     */
    it("runs every endpoint call in its own context, anchored on the primary", async ({
      expect,
    }) => {
      const alepha = Alepha.create();
      const ctx = { acceptWebSocket: () => {}, getWebSockets: () => [] };
      const room = new WebSocketRoom(ctx, {}) as any;
      const seen: unknown[] = [];
      const contexts: unknown[] = [];

      await room.onPrimary(alepha, async () => {
        seen.push(alepha.store.get("alepha.orm.d1.bookmark" as any));
        contexts.push(alepha.store.get("context" as any));
      });
      await room.onPrimary(alepha, async () => {
        contexts.push(alepha.store.get("context" as any));
      });

      expect(seen).toEqual(["first-primary"]);
      expect(alepha.store.get("alepha.orm.d1.bookmark" as any)).toBeUndefined();
      expect(contexts[0]).not.toBe(contexts[1]);
    });
  });

  describe("assertReplyRoom", () => {
    /**
     * On Cloudflare, `reply()` always fans out over the CURRENT Durable
     * Object's room — there is no cross-DO hop like Node's `$topic` bus.
     * A handler calling `reply({ roomId: "other" })` would otherwise
     * silently land the message in the sender's own room instead of
     * "other", so this must throw rather than pass silently.
     */
    it("throws when opts.roomId differs from the connection's room", ({
      expect,
    }) => {
      const ctx = { acceptWebSocket: () => {}, getWebSockets: () => [] };
      const room = new WebSocketRoom(ctx, {}) as any;

      expect(() => room.assertReplyRoom("other-room", "room-a")).toThrow(
        /reply\(\) cannot target a different room/,
      );
    });

    it("does not throw when opts.roomId is undefined", ({ expect }) => {
      const ctx = { acceptWebSocket: () => {}, getWebSockets: () => [] };
      const room = new WebSocketRoom(ctx, {}) as any;

      expect(() => room.assertReplyRoom(undefined, "room-a")).not.toThrow();
    });

    it("does not throw when opts.roomId matches the connection's room", ({
      expect,
    }) => {
      const ctx = { acceptWebSocket: () => {}, getWebSockets: () => [] };
      const room = new WebSocketRoom(ctx, {}) as any;

      expect(() => room.assertReplyRoom("room-a", "room-a")).not.toThrow();
    });
  });

  describe("runtime rules unit", () => {
    it("wraps handleRawMessage in a message RuntimeUnit and honors endpoint.rules overrides", async ({
      expect,
    }) => {
      const alepha = Alepha.create();
      const rules = alepha.inject(RuntimeRulesProvider);
      const recorder = alepha.inject(RuntimeViolationRecorder);
      await alepha.start();

      const ws = new FakeWs({
        connectionId: "c1",
        userId: "u1",
        roomId: "r1",
        channelPath: "/ws/chat",
      });
      const ctx = { acceptWebSocket: () => {}, getWebSockets: () => [ws] };
      const room = new WebSocketRoom(ctx, {});
      let seenRoute: string | undefined;
      let seenKind: string | undefined;

      const endpoint = {
        channel: {
          options: {
            path: "/ws/chat",
            schema: { out: z.object({ text: z.text() }) },
          },
        },
        rules: {
          "test.disabled": { enabled: false, reason: "exempt in test" },
        },
        handler: async () => {
          const unit = rules.currentUnit();
          seenRoute = unit?.route;
          seenKind = unit?.kind;
          rules.judge({
            rule: "test.disabled",
            options: { enabled: true, limit: 1 },
            measured: 10,
            unit: "calls",
          });
          rules.judge({
            rule: "test.active",
            options: { enabled: true, limit: 1 },
            measured: 5,
            unit: "calls",
          });
        },
      };

      const probe = room as any;
      probe.withEndpoint = async (_path: string, fn: any) => fn(endpoint);
      probe.getAlepha = () => alepha;

      await probe.handleRawMessage(
        ws,
        {
          connectionId: "c1",
          userId: "u1",
          roomId: "r1",
          channelPath: "/ws/chat",
        },
        JSON.stringify({ text: "hello" }),
      );

      expect(seenKind).toBe("message");
      expect(seenRoute).toBe("/ws/chat");
      recorder.expectNone("test.disabled");
      const active = recorder.expectOne("test.active");
      expect(active).toMatchObject({
        rule: "test.active",
        route: "/ws/chat",
        measured: 5,
      });

      await alepha.stop();
    });
  });
});
