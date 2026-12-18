export type PushPermissionState = "granted" | "denied" | "prompt";

export interface PushNotificationMessage {
  id?: string;
  title?: string;
  body?: string;
  data: Record<string, string>;
  href?: string;
}

export interface PushNotificationTapEvent {
  notification: PushNotificationMessage;
  actionId?: string;
}
