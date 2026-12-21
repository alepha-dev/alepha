import {
  DeviceProvider,
  MemoryDeviceProvider,
  MemoryPushNotificationsProvider,
  PushNotificationsProvider,
} from "@alepha/capacitor";
import { Alepha } from "alepha";
import { ReactRouter } from "alepha/react/router";
import { currentUserAtom } from "alepha/security";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NativePush } from "./NativePush.ts";

const calls: string[] = [];
let wanted = false;

/**
 * The two controllers it calls, recorded.
 */
class RecordedPush extends NativePush {
  protected override readonly devices = {
    registerNotificationDevice: async ({ body }: any) =>
      void calls.push(`+${body.platform}:${body.token}`),
    unregisterNotificationDevice: async ({ body }: any) =>
      void calls.push(`-${body.token}`),
  } as any;
  protected override readonly subscriptions = {
    getPushSubscription: async () => ({ wanted }),
  } as any;
}

class RecordedRouter {
  public async push(path: string): Promise<void> {
    calls.push(`open ${path}`);
  }
}

describe("NativePush", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
    calls.length = 0;
    wanted = false;
  });

  const create = () => {
    const app = Alepha.create({ env: { LOG_LEVEL: "silent" } })
      .with({
        provide: PushNotificationsProvider,
        use: MemoryPushNotificationsProvider,
      })
      .with({ provide: DeviceProvider, use: MemoryDeviceProvider })
      .with({ provide: ReactRouter, use: RecordedRouter as any });
    app.inject(RecordedPush);
    alepha = app;
    const signIn = (id?: string) =>
      app.store.set(currentUserAtom, id ? { id, roles: [] } : undefined);
    return { app, push: app.inject(MemoryPushNotificationsProvider), signIn };
  };

  it("asks nothing at the first opening, and asks once push is turned on", async () => {
    const { app, push, signIn } = create();
    await app.start();
    signIn("ada");
    await new Promise((done) => setTimeout(done, 20));
    expect(push.requestCount).toBe(0);
    expect(calls).toEqual([]);

    await app.events.emit("lore:push:wanted", {});
    expect(push.requestCount).toBe(1);
    expect(calls).toEqual(["+ios:memory-fcm-token"]);
  });

  it("asks after a sign-in somebody who already wants push", async () => {
    wanted = true;
    const { app, push, signIn } = create();
    await app.start();
    signIn("ada");
    await vi.waitFor(() => expect(calls).toEqual(["+ios:memory-fcm-token"]));
    expect(push.requestCount).toBe(1);
  });

  it("registers a new token, and leaves on sign-out", async () => {
    const { app, push, signIn } = create();
    push.permission = "granted";
    await app.start();
    signIn("ada");
    await vi.waitFor(() => expect(calls).toHaveLength(1));

    await push.emitTokenRefresh("second");
    await push.emitTokenRefresh("second");
    await app.events.emit("react:auth:logout:before", {});
    expect(calls).toEqual(["+ios:memory-fcm-token", "+ios:second", "-second"]);
    expect(push.deleteCount).toBe(1);
  });

  it("does nothing without Firebase's files, or when the phone said no", async () => {
    const { app, push, signIn } = create();
    push.available = false;
    await app.start();
    signIn("ada");
    await app.events.emit("lore:push:wanted", {});
    push.available = true;
    push.permissionOnRequest = "denied";
    await app.events.emit("lore:push:wanted", {});
    expect(calls).toEqual([]);
  });

  it("opens what was tapped, the tap that started the app included, and only a path of this app", async () => {
    const { app, push } = create();
    const tap = (href?: string) =>
      push.emitNotificationTap({ notification: { href } } as any);
    await tap("/acme/quests/12");
    expect(calls).toEqual([]);

    await app.start();
    expect(calls).toEqual(["open /acme/quests/12"]);

    await tap("/acme/chat");
    for (const href of [
      undefined,
      "https://evil.example",
      "//evil.example",
      "/\\evil.example",
      "javascript:alert(1)",
      "acme",
    ]) {
      await tap(href);
    }
    expect(calls).toEqual(["open /acme/quests/12", "open /acme/chat"]);
  });
});
