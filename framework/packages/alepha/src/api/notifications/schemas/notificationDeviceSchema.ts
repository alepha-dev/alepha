import { type Infer, z } from "alepha";

import { notificationDevicePlatformSchema } from "../entities/notificationDeviceEntity.ts";

export const registerNotificationDeviceSchema = z.object({
  token: z.text({ minLength: 1, maxLength: 512 }),
  platform: notificationDevicePlatformSchema,
  deviceId: z.text({ maxLength: 128 }).optional(),
  appVersion: z.text({ maxLength: 64 }).optional(),
});

export type RegisterNotificationDeviceInput = Infer<
  typeof registerNotificationDeviceSchema
>;

export const unregisterNotificationDeviceSchema = z.object({
  token: z.text({ minLength: 1, maxLength: 512 }),
});

export const notificationDeviceResourceSchema = z.object({
  id: z.uuid(),
  platform: notificationDevicePlatformSchema,
  deviceId: z.text().optional(),
  appVersion: z.text().optional(),
  lastSeenAt: z.datetime(),
});

export type NotificationDeviceResource = Infer<
  typeof notificationDeviceResourceSchema
>;
