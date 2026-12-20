import { $inject, Alepha } from "alepha";
import { $logger } from "alepha/logger";

import type {
  PushNotificationMessage,
  PushNotificationTapEvent,
  PushPermissionState,
} from "../interfaces/PushNotification.ts";

/**
 * Push notifications for a Capacitor native shell.
 *
 * The base implementation is a safe no-op for plain browser builds. Inside a
 * native shell, {@link AlephaCapacitor} substitutes
 * {@link NativePushNotificationsProvider}. In specs, substitute
 * {@link MemoryPushNotificationsProvider}.
 */
export class PushNotificationsProvider {
  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();

  protected readonly tokenListeners = new Set<(token: string) => void>();
  protected readonly receivedListeners = new Set<
    (message: PushNotificationMessage) => void
  >();
  protected readonly tapListeners = new Set<
    (event: PushNotificationTapEvent) => void
  >();

  /**
   * True when the underlying native push plugin is compiled into the shell.
   */
  public isAvailable(): boolean {
    return false;
  }

  public async checkPermissions(): Promise<PushPermissionState> {
    return "denied";
  }

  public async requestPermissions(): Promise<PushPermissionState> {
    return "denied";
  }

  public async getToken(): Promise<string | undefined> {
    return undefined;
  }

  public async deleteToken(): Promise<void> {}

  public onTokenRefresh(listener: (token: string) => void): () => void {
    this.tokenListeners.add(listener);
    return () => {
      this.tokenListeners.delete(listener);
    };
  }

  public onNotificationReceived(
    listener: (message: PushNotificationMessage) => void,
  ): () => void {
    this.receivedListeners.add(listener);
    return () => {
      this.receivedListeners.delete(listener);
    };
  }

  public onNotificationTap(
    listener: (event: PushNotificationTapEvent) => void,
  ): () => void {
    this.tapListeners.add(listener);
    return () => {
      this.tapListeners.delete(listener);
    };
  }

  protected async dispatchTokenRefresh(token: string): Promise<void> {
    for (const listener of Array.from(this.tokenListeners)) {
      try {
        await Promise.resolve().then(() => listener(token));
      } catch (error) {
        this.log.error("A push token refresh listener failed", error);
      }
    }
    await this.alepha.events.emit("capacitor:push:tokenRefreshed", { token });
  }

  protected async dispatchReceived(
    notification: PushNotificationMessage,
  ): Promise<void> {
    for (const listener of Array.from(this.receivedListeners)) {
      try {
        await Promise.resolve().then(() => listener(notification));
      } catch (error) {
        this.log.error("A push notification listener failed", error);
      }
    }
    await this.alepha.events.emit("capacitor:push:received", { notification });
  }

  protected async dispatchTap(event: PushNotificationTapEvent): Promise<void> {
    for (const listener of Array.from(this.tapListeners)) {
      try {
        await Promise.resolve().then(() => listener(event));
      } catch (error) {
        this.log.error("A push notification tap listener failed", error);
      }
    }
    await this.alepha.events.emit("capacitor:push:tapped", event);
  }
}
