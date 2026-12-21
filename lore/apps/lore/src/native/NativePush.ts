import { DeviceProvider, PushNotificationsProvider } from "@alepha/capacitor";
import type { SubscriptionController } from "@lore/core/api";
import { $hook, $inject, Alepha } from "alepha";
import type { NotificationDeviceController } from "alepha/api/notifications";
import { $logger } from "alepha/logger";
import { ReactRouter } from "alepha/react/router";
import { currentUserAtom } from "alepha/security";
import { $client } from "alepha/server/links";

/**
 * This phone's place in Lore's push channel (#Q5949).
 *
 * - **Registered** for whoever is signed in, again when the token rotates,
 *   and **unregistered** before a sign-out ends the session: a phone somebody
 *   signed out of must not go on receiving their notifications.
 * - **The phone's question** is put when somebody turns push on, or after a
 *   sign-in when they already have a subscription to it, never at the first
 *   opening: both systems let an app ask once.
 * - **A tap** opens the notification's page, also when it is what started the
 *   app.
 *
 * A build without Firebase's files has no push, and this does nothing.
 */
export class NativePush {
  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();
  protected readonly push = $inject(PushNotificationsProvider);
  protected readonly device = $inject(DeviceProvider);
  protected readonly devices = $client<NotificationDeviceController>();
  protected readonly subscriptions = $client<SubscriptionController>();

  /**
   * Who the phone is registered for, with which token.
   */
  protected registered?: { userId: string; token: string };

  /**
   * The tap that started the app, until the first page is there.
   */
  protected early?: `/${string}`;
  protected routed = false;

  protected readonly onReady = $hook({
    on: "ready",
    priority: "last",
    handler: async () => {
      this.routed = true;
      const early = this.early;
      this.early = undefined;
      if (early) {
        await this.open(early);
      }
      void this.sync();
    },
  });

  protected readonly onUser = $hook({
    on: "state:mutated",
    handler: ({ key }) => {
      if (key === currentUserAtom.key && this.routed) {
        void this.sync();
      }
    },
  });

  protected readonly onToken = $hook({
    on: "capacitor:push:tokenRefreshed",
    handler: ({ token }) => this.guard(() => this.register(token)),
  });

  protected readonly onWanted = $hook({
    on: "lore:push:wanted",
    handler: () => this.guard(() => this.enable(true)),
  });

  protected readonly onSignOut = $hook({
    on: "react:auth:logout:before",
    handler: () => this.guard(() => this.unregister()),
  });

  protected readonly onTap = $hook({
    on: "capacitor:push:tapped",
    handler: async ({ notification }) => {
      const path = this.pathOf(notification.href);
      if (!path) {
        return;
      }
      if (!this.routed) {
        this.early = path;
        return;
      }
      await this.open(path);
    },
  });

  /**
   * After a sign-in or at opening: register, asking first only somebody who
   * already wants push.
   */
  public sync(): Promise<void> {
    return this.guard(async () => {
      const userId = this.alepha.store.get(currentUserAtom)?.id;
      if (!userId || userId === this.registered?.userId) {
        return;
      }
      await this.enable(false);
    });
  }

  protected async enable(ask: boolean): Promise<void> {
    if (!this.push.isAvailable()) {
      return;
    }
    let permission = await this.push.checkPermissions();
    if (permission === "prompt" && (ask || (await this.wanted()))) {
      permission = await this.push.requestPermissions();
    }
    if (permission !== "granted") {
      return;
    }
    const token = await this.push.getToken();
    if (token) {
      await this.register(token);
    }
  }

  protected async wanted(): Promise<boolean> {
    return (await this.subscriptions.getPushSubscription()).wanted;
  }

  protected async register(token: string): Promise<void> {
    const userId = this.alepha.store.get(currentUserAtom)?.id;
    if (
      !userId ||
      (this.registered?.userId === userId && this.registered.token === token)
    ) {
      return;
    }
    const { platform, model } = await this.device.info();
    if (platform !== "ios" && platform !== "android") {
      return;
    }
    await this.devices.registerNotificationDevice({
      body: { token, platform, deviceId: model },
    });
    this.registered = { userId, token };
  }

  protected async unregister(): Promise<void> {
    const registered = this.registered;
    this.registered = undefined;
    if (!registered) {
      return;
    }
    try {
      await this.devices.unregisterNotificationDevice({
        body: { token: registered.token },
      });
    } finally {
      // Dead at Firebase too, for when Lore could not be told.
      await this.push.deleteToken();
    }
  }

  protected async open(path: `/${string}`): Promise<void> {
    await this.alepha.inject(ReactRouter).push(path);
  }

  /**
   * A path of this app, or nothing: `//host` and `/\host` are other origins.
   */
  protected pathOf(href: string | undefined): `/${string}` | undefined {
    return href && /^\/(?![/\\])/.test(href)
      ? (href as `/${string}`)
      : undefined;
  }

  /**
   * Push never breaks what set it off: a sign-in, a sign-out, a checkbox.
   */
  protected async guard(run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (error) {
      this.log.warn("Push notifications are not set up on this phone", error);
    }
  }
}
