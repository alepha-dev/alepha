import type {
  PushNotificationMessage,
  PushNotificationTapEvent,
  PushPermissionState,
} from "../interfaces/PushNotification.ts";
import { PushNotificationsProvider } from "./PushNotificationsProvider.ts";

/**
 * In-memory push notifications provider for specs.
 */
export class MemoryPushNotificationsProvider extends PushNotificationsProvider {
  public available = true;
  public permission: PushPermissionState = "prompt";
  public permissionOnRequest: PushPermissionState = "granted";
  public token: string | undefined = "memory-fcm-token";
  public requestCount = 0;
  public deleteCount = 0;

  public override isAvailable(): boolean {
    return this.available;
  }

  public override async checkPermissions(): Promise<PushPermissionState> {
    return this.permission;
  }

  public override async requestPermissions(): Promise<PushPermissionState> {
    this.requestCount++;
    this.permission = this.permissionOnRequest;
    return this.permission;
  }

  public override async getToken(): Promise<string | undefined> {
    return this.permission === "granted" ? this.token : undefined;
  }

  public override async deleteToken(): Promise<void> {
    this.deleteCount++;
    this.token = undefined;
  }

  public async emitTokenRefresh(token: string): Promise<void> {
    this.token = token;
    await this.dispatchTokenRefresh(token);
  }

  public async emitNotificationReceived(
    notification: PushNotificationMessage,
  ): Promise<void> {
    await this.dispatchReceived(notification);
  }

  public async emitNotificationTap(
    event: PushNotificationTapEvent,
  ): Promise<void> {
    await this.dispatchTap(event);
  }
}
