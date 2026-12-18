import {
  Capacitor,
  type PluginListenerHandle,
  registerPlugin,
} from "@capacitor/core";
import { $hook } from "alepha";

import type {
  PushNotificationMessage,
  PushPermissionState,
} from "../interfaces/PushNotification.ts";
import { PushNotificationsProvider } from "./PushNotificationsProvider.ts";

interface NativeFirebaseNotification {
  id?: string;
  title?: string;
  body?: string;
  data?: Record<string, unknown>;
}

interface FirebaseMessagingNativePlugin {
  checkPermissions(): Promise<{ receive: string }>;
  requestPermissions(): Promise<{ receive: string }>;
  getToken(): Promise<{ token: string }>;
  deleteToken(): Promise<void>;
  addListener(
    eventName: "tokenReceived",
    listenerFunc: (event: { token: string }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "notificationReceived",
    listenerFunc: (event: { notification: NativeFirebaseNotification }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "notificationActionPerformed",
    listenerFunc: (event: {
      actionId?: string;
      notification: NativeFirebaseNotification;
    }) => void,
  ): Promise<PluginListenerHandle>;
}

const FirebaseMessaging = registerPlugin<FirebaseMessagingNativePlugin>(
  "FirebaseMessaging",
);

/**
 * Push notifications over `@capacitor-firebase/messaging`.
 *
 * Talks directly to the registered native `FirebaseMessaging` plugin via
 * `@capacitor/core`'s `registerPlugin`, so apps that do not install
 * `@capacitor-firebase/messaging` never hit a bundler resolution error and
 * `isAvailable()` cleanly returns `false`.
 */
export class NativePushNotificationsProvider extends PushNotificationsProvider {
  protected handles: PluginListenerHandle[] = [];

  public override isAvailable(): boolean {
    return (
      Capacitor.isNativePlatform() &&
      Capacitor.isPluginAvailable("FirebaseMessaging")
    );
  }

  protected readonly onStart = $hook({
    on: "start",
    handler: async () => {
      if (!this.isAvailable()) {
        return;
      }

      const tokenHandle = await FirebaseMessaging.addListener(
        "tokenReceived",
        (event) => {
          if (!event.token) return;
          this.dispatchTokenRefresh(event.token).catch((error) => {
            this.log.error("Failed handling push token refresh", error);
          });
        },
      );

      const receivedHandle = await FirebaseMessaging.addListener(
        "notificationReceived",
        (event) => {
          const message = this.normalizeNotification(event.notification);
          this.dispatchReceived(message).catch((error) => {
            this.log.error("Failed handling received push notification", error);
          });
        },
      );

      const tapHandle = await FirebaseMessaging.addListener(
        "notificationActionPerformed",
        (event) => {
          const notification = this.normalizeNotification(event.notification);
          this.dispatchTap({
            notification,
            actionId: event.actionId,
          }).catch((error) => {
            this.log.error("Failed handling tapped push notification", error);
          });
        },
      );

      this.handles.push(tokenHandle, receivedHandle, tapHandle);
    },
  });

  protected readonly onStop = $hook({
    on: "stop",
    handler: async () => {
      const current = this.handles;
      this.handles = [];
      for (const handle of current) {
        await handle.remove();
      }
    },
  });

  public override async checkPermissions(): Promise<PushPermissionState> {
    if (!this.isAvailable()) return "denied";
    const result = await FirebaseMessaging.checkPermissions();
    return this.normalizePermission(result.receive);
  }

  public override async requestPermissions(): Promise<PushPermissionState> {
    if (!this.isAvailable()) return "denied";
    const result = await FirebaseMessaging.requestPermissions();
    return this.normalizePermission(result.receive);
  }

  public override async getToken(): Promise<string | undefined> {
    if (!this.isAvailable()) return undefined;
    const result = await FirebaseMessaging.getToken();
    return result.token || undefined;
  }

  public override async deleteToken(): Promise<void> {
    if (!this.isAvailable()) return;
    await FirebaseMessaging.deleteToken();
  }

  protected normalizePermission(state: string): PushPermissionState {
    if (state === "granted") return "granted";
    if (state === "denied") return "denied";
    return "prompt";
  }

  protected normalizeNotification(
    raw: NativeFirebaseNotification,
  ): PushNotificationMessage {
    const data: Record<string, string> = {};
    if (raw.data && typeof raw.data === "object") {
      for (const [k, v] of Object.entries(raw.data)) {
        if (v !== undefined && v !== null) {
          data[k] = String(v);
        }
      }
    }
    return {
      id: raw.id,
      title: raw.title,
      body: raw.body,
      data,
      href: data.href || undefined,
    };
  }
}
