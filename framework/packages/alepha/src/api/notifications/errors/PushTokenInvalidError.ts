import { $error } from "alepha";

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
