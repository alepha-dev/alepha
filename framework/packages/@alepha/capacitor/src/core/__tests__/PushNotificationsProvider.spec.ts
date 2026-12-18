import { Alepha } from "alepha";
import { describe, expect, it } from "vitest";

import {
  AlephaCapacitor,
  MemoryPushNotificationsProvider,
  type PushNotificationMessage,
  type PushNotificationTapEvent,
  PushNotificationsProvider,
} from "../index.ts";

describe("PushNotificationsProvider", () => {
  it("falls back to safe web no-ops by default", async () => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } }).with(
      AlephaCapacitor,
    );
    await alepha.start();

    const push = alepha.inject(PushNotificationsProvider);
    expect(push.isAvailable()).toBe(false);
    expect(await push.checkPermissions()).toBe("denied");
    expect(await push.requestPermissions()).toBe("denied");
    expect(await push.getToken()).toBeUndefined();

    await alepha.stop();
  });

  it("supports permissions, tokens, listeners, and hooks via MemoryPushNotificationsProvider", async () => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } })
      .with({
        provide: PushNotificationsProvider,
        use: MemoryPushNotificationsProvider,
      })
      .with(AlephaCapacitor);
    await alepha.start();

    const push = alepha.inject(
      PushNotificationsProvider,
    ) as MemoryPushNotificationsProvider;
    expect(push.isAvailable()).toBe(true);
    expect(await push.checkPermissions()).toBe("prompt");
    expect(await push.getToken()).toBeUndefined();

    expect(await push.requestPermissions()).toBe("granted");
    expect(push.requestCount).toBe(1);
    expect(await push.getToken()).toBe("memory-fcm-token");

    const tokens: string[] = [];
    const received: PushNotificationMessage[] = [];
    const tapped: PushNotificationTapEvent[] = [];

    const offToken = push.onTokenRefresh((t) => tokens.push(t));
    const offReceived = push.onNotificationReceived((m) => received.push(m));
    const offTap = push.onNotificationTap((e) => tapped.push(e));

    await push.emitTokenRefresh("new-fcm-token");
    await push.emitNotificationReceived({
      title: "Match",
      body: "Thomas a rejoint",
      data: { clubSlug: "sandbox", href: "/matches" },
      href: "/matches",
    });
    await push.emitNotificationTap({
      notification: {
        title: "Match",
        data: { clubSlug: "sandbox", href: "/matches" },
        href: "/matches",
      },
      actionId: "tap",
    });

    expect(tokens).toEqual(["new-fcm-token"]);
    expect(received).toHaveLength(1);
    expect(tapped[0]?.notification.href).toBe("/matches");

    offToken();
    offReceived();
    offTap();

    await push.deleteToken();
    expect(push.deleteCount).toBe(1);
    expect(await push.getToken()).toBeUndefined();

    await alepha.stop();
  });
});
