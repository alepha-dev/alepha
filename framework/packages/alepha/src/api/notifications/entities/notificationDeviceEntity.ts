import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

export const notificationDevicePlatformSchema = z.enum([
  "ios",
  "android",
  "web",
]);

export type NotificationDevicePlatform = Infer<
  typeof notificationDevicePlatformSchema
>;

/**
 * One push-capable device registered for a user.
 *
 * `userId` is a bare uuid with no foreign key, for the same reason
 * `notification_inbox.userId` is: this module imports nothing from
 * `alepha/api/users`. Call `NotificationDeviceService.deleteForUser(userId)`
 * from the app's `user:delete:before` hook to clean up rows on account removal.
 *
 * `token` is globally unique: when another account signs into the same device,
 * registering the token reassigns it to the new `userId` so the previous user
 * stops receiving notifications on a device they no longer hold.
 */
export const notificationDeviceEntity = $entity({
  name: "notification_devices",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    userId: z.uuid(),
    // The address a push is sent to.
    token: z.text({ maxLength: 512, secret: true }),
    platform: notificationDevicePlatformSchema,
    deviceId: z.text({ maxLength: 128 }).nullable().optional(),
    appVersion: z.text({ maxLength: 64 }).nullable().optional(),
    lastSeenAt: z.datetime(),
  }),
  indexes: [{ columns: ["token"], unique: true }, { columns: ["userId"] }],
});

export type NotificationDeviceEntity = Infer<
  typeof notificationDeviceEntity.schema
>;
