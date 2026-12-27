import { Alepha } from "alepha";
import { describe, expect, it } from "vitest";

import {
  AlephaCapacitor,
  MemoryPushNotificationsProvider,
  NativePushNotificationsProvider,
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
      data: { tenantSlug: "sandbox", href: "/matches" },
      href: "/matches",
    });
    await push.emitNotificationTap({
      notification: {
        title: "Match",
        data: { tenantSlug: "sandbox", href: "/matches" },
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

  it("isolates throwing listeners and still invokes later listeners and emits Alepha events (#Q5735)", async () => {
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

    const seenTokens: string[] = [];
    const seenReceived: string[] = [];
    const seenTapped: string[] = [];
    const emitted: string[] = [];

    alepha.events.on("capacitor:push:tokenRefreshed", ({ token }) => {
      emitted.push(`token:${token}`);
    });
    alepha.events.on("capacitor:push:received", ({ notification }) => {
      emitted.push(`received:${notification.title}`);
    });
    alepha.events.on("capacitor:push:tapped", ({ actionId }) => {
      emitted.push(`tapped:${actionId}`);
    });

    push.onTokenRefresh(() => {
      throw new Error("boom token");
    });
    push.onTokenRefresh((t) => seenTokens.push(t));

    push.onNotificationReceived(() => {
      throw new Error("boom received");
    });
    push.onNotificationReceived((m) => seenReceived.push(m.title ?? ""));

    push.onNotificationTap(() => {
      throw new Error("boom tap");
    });
    push.onNotificationTap((e) => seenTapped.push(e.actionId ?? ""));

    await push.emitTokenRefresh("tok-1");
    await push.emitNotificationReceived({ title: "Hello", data: {} });
    await push.emitNotificationTap({
      notification: { title: "Hello", data: {} },
      actionId: "open",
    });

    expect(seenTokens).toEqual(["tok-1"]);
    expect(seenReceived).toEqual(["Hello"]);
    expect(seenTapped).toEqual(["open"]);
    expect(emitted).toEqual(["token:tok-1", "received:Hello", "tapped:open"]);

    await alepha.stop();
  });

  it("cleans up partial addListener handles if onStart fails and resolves plugin lazily (#Q5735)", async () => {
    const removed: string[] = [];
    let getPluginCalls = 0;

    class PartialFailNativePushProvider extends NativePushNotificationsProvider {
      public override isAvailable(): boolean {
        return true;
      }

      protected override getPlugin() {
        getPluginCalls++;
        return {
          checkPermissions: async () => ({ receive: "granted" }),
          requestPermissions: async () => ({ receive: "granted" }),
          getToken: async () => ({ token: "t" }),
          deleteToken: async () => {},
          addListener: async (eventName: string) => {
            if (eventName === "notificationActionPerformed") {
              throw new Error("third listener failed");
            }
            return {
              remove: async () => {
                removed.push(eventName);
              },
            };
          },
        };
      }
    }

    const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } }).with({
      provide: PushNotificationsProvider,
      use: PartialFailNativePushProvider,
    });
    // Plugin must not be touched during construction (lazy).
    alepha.inject(PushNotificationsProvider);
    expect(getPluginCalls).toBe(0);

    await expect(alepha.start()).rejects.toThrow("third listener failed");
    expect(getPluginCalls).toBe(1);
    expect(removed).toEqual(["tokenReceived", "notificationReceived"]);
  });
});
