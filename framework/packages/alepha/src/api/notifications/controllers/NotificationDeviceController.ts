import { $inject, z } from "alepha";
import { $secure } from "alepha/security";
import { $action, okSchema } from "alepha/server";

import type { NotificationDeviceEntity } from "../entities/notificationDeviceEntity.ts";
import {
  type NotificationDeviceResource,
  notificationDeviceResourceSchema,
  registerNotificationDeviceSchema,
  unregisterNotificationDeviceSchema,
} from "../schemas/notificationDeviceSchema.ts";
import { NotificationDeviceService } from "../services/NotificationDeviceService.ts";

/**
 * Self-service push device registration for authenticated callers.
 *
 * Bare `$secure()` with no permission, following `NotificationInboxController`:
 * every operation is scoped to `user.id`, and raw push tokens are never
 * returned in list responses.
 */
export class NotificationDeviceController {
  protected readonly url: string = "/notifications/devices";
  protected readonly group: string = "notifications";
  protected readonly devices = $inject(NotificationDeviceService);

  public readonly listNotificationDevices = $action({
    method: "GET",
    path: this.url,
    group: this.group,
    use: [$secure()],
    description: "List the caller's registered push devices",
    schema: {
      response: z.array(notificationDeviceResourceSchema),
    },
    handler: async ({ user }) => {
      const rows = await this.devices.listForUser(user.id);
      return rows.map((row) => this.toResource(row));
    },
  });

  public readonly registerNotificationDevice = $action({
    method: "POST",
    path: this.url,
    group: this.group,
    use: [$secure()],
    description: "Register or refresh a push notification device token",
    schema: {
      body: registerNotificationDeviceSchema,
      response: notificationDeviceResourceSchema,
    },
    handler: async ({ body, user }) => {
      const row = await this.devices.register(user.id, body);
      return this.toResource(row);
    },
  });

  /**
   * Uses POST with a body rather than a `:token` path param because FCM tokens
   * contain colons and exceed 150 characters, which do not belong in URLs or
   * access logs.
   */
  public readonly unregisterNotificationDevice = $action({
    method: "POST",
    path: `${this.url}/unregister`,
    group: this.group,
    use: [$secure()],
    description: "Unregister a push notification device token",
    schema: {
      body: unregisterNotificationDeviceSchema,
      response: okSchema,
    },
    handler: async ({ body, user }) => {
      await this.devices.unregister(user.id, body.token);
      return { ok: true };
    },
  });

  protected toResource(
    row: NotificationDeviceEntity,
  ): NotificationDeviceResource {
    return {
      id: row.id,
      platform: row.platform,
      deviceId: row.deviceId ?? undefined,
      appVersion: row.appVersion ?? undefined,
      lastSeenAt: row.lastSeenAt,
    };
  }
}
