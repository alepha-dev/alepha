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

/**
 * Push notifications over `@capacitor-firebase/messaging`.
 *
 * Talks directly to the registered native `FirebaseMessaging` plugin via
 * `@capacitor/core`'s `registerPlugin`, so apps that do not install
 * `@capacitor-firebase/messaging` never hit a bundler resolution error and
 * `isAvailable()` cleanly returns `false`.
 */
export class NativePushNotificationsProvider extends PushNotificationsProvider {
  protected plugin?: FirebaseMessagingNativePlugin;
  protected handles: PluginListenerHandle[] = [];

  protected getPlugin(): FirebaseMessagingNativePlugin {
    this.plugin ??=
      registerPlugin<FirebaseMessagingNativePlugin>("FirebaseMessaging");
    return this.plugin;
  }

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

      const plugin = this.getPlugin();
      const added: PluginListenerHandle[] = [];
      try {
        const tokenHandle = await plugin.addListener(
          "tokenReceived",
          (event) => {
            if (!event.token) return;
            this.dispatchTokenRefresh(event.token).catch((error) => {
              this.log.error("Failed handling push token refresh", error);
            });
          },
        );
        added.push(tokenHandle);

        const receivedHandle = await plugin.addListener(
          "notificationReceived",
          (event) => {
            const message = this.normalizeNotification(event.notification);
            this.dispatchReceived(message).catch((error) => {
              this.log.error(
                "Failed handling received push notification",
                error,
              );
            });
          },
        );
        added.push(receivedHandle);

        const tapHandle = await plugin.addListener(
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
        added.push(tapHandle);
      } catch (error) {
        for (const handle of added) {
          await handle.remove().catch(() => {});
        }
        throw error;
      }

      this.handles.push(...added);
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
    const result = await this.getPlugin().checkPermissions();
    return this.normalizePermission(result.receive);
  }

  public override async requestPermissions(): Promise<PushPermissionState> {
    if (!this.isAvailable()) return "denied";
    const result = await this.getPlugin().requestPermissions();
    return this.normalizePermission(result.receive);
  }

  public override async getToken(): Promise<string | undefined> {
    if (!this.isAvailable()) return undefined;
    const result = await this.getPlugin().getToken();
    return result.token || undefined;
  }

  public override async deleteToken(): Promise<void> {
    if (!this.isAvailable()) return;
    await this.getPlugin().deleteToken();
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
        if (typeof v === "string") {
          data[k] = v;
        } else if (typeof v === "number" || typeof v === "boolean") {
          data[k] = String(v);
        } else if (v !== undefined && v !== null) {
          data[k] = JSON.stringify(v);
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
