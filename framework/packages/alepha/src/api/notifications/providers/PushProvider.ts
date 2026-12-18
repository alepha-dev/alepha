import type { NotificationDevicePlatform } from "../entities/notificationDeviceEntity.ts";

export { PushTokenInvalidError } from "../errors/PushTokenInvalidError.ts";

export interface PushSendOptions {
  token: string;
  platform?: NotificationDevicePlatform;
  title: string;
  body?: string;
  href?: string;
  data?: Record<string, string>;
  badge?: number;
  sound?: string;
}

export interface PushSendResult {
  messageId?: string;
}

/**
 * Swappable transport for delivering push notifications to a device token.
 */
export abstract class PushProvider {
  public abstract send(options: PushSendOptions): Promise<PushSendResult>;
}
