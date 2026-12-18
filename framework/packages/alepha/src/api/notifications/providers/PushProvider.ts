import { $error } from "alepha";

import type { NotificationDevicePlatform } from "../entities/notificationDeviceEntity.ts";

/**
 * Thrown by a {@link PushProvider} when a device token is permanently invalid
 * (e.g. app uninstalled, FCM `UNREGISTERED` / `NOT_FOUND`).
 *
 * {@link NotificationPushChannel} catches this error to delete the stale token
 * row from `notification_devices` without failing or suppressing the user's
 * other devices.
 */
export const PushTokenInvalidError = $error({
  name: "PUSH_TOKEN_INVALID",
  message: "Push device token is no longer valid",
});

export type PushTokenInvalidError = InstanceType<typeof PushTokenInvalidError>;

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
