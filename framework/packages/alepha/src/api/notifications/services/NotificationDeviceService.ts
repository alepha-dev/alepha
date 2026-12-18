import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";

import {
  type NotificationDeviceEntity,
  notificationDeviceEntity,
} from "../entities/notificationDeviceEntity.ts";
import type { RegisterNotificationDeviceInput } from "../schemas/notificationDeviceSchema.ts";

/**
 * Manages push notification device tokens for users.
 */
export class NotificationDeviceService {
  protected readonly repo = $repository(notificationDeviceEntity);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * Register or refresh a device token for `userId`.
   *
   * If the same token was previously held by another account on the same
   * physical device, ownership moves to `userId` so pushes never leak across
   * accounts.
   */
  public async register(
    userId: string,
    input: RegisterNotificationDeviceInput,
  ): Promise<NotificationDeviceEntity> {
    const token = input.token.trim();
    const now = this.dateTime.nowISOString();

    const existing = await this.repo.findOne({
      where: { token: { eq: token } },
    });

    if (existing) {
      return await this.repo.updateById(existing.id, {
        userId,
        platform: input.platform,
        deviceId: input.deviceId ?? null,
        appVersion: input.appVersion ?? null,
        lastSeenAt: now,
      });
    }

    return await this.repo.create({
      userId,
      token,
      platform: input.platform,
      deviceId: input.deviceId ?? null,
      appVersion: input.appVersion ?? null,
      lastSeenAt: now,
    });
  }

  /**
   * Unregister a token belonging to `userId`. Scoped to `userId` so a caller
   * cannot revoke another account's device.
   */
  public async unregister(userId: string, token: string): Promise<boolean> {
    const removed = await this.repo.deleteMany({
      userId: { eq: userId },
      token: { eq: token.trim() },
    });
    return removed.length > 0;
  }

  /**
   * All registered devices for `userId`, newest seen first.
   */
  public async listForUser(
    userId: string,
  ): Promise<NotificationDeviceEntity[]> {
    return await this.repo.findMany({
      where: { userId: { eq: userId } },
      orderBy: [{ column: "lastSeenAt", direction: "desc" }],
    });
  }

  /**
   * Remove tokens that the push provider reported as permanently invalid
   * (`UNREGISTERED` / `INVALID_ARGUMENT`).
   */
  public async deleteByTokens(tokens: string[]): Promise<number> {
    const unique = [...new Set(tokens.map((t) => t.trim()).filter(Boolean))];
    if (unique.length === 0) {
      return 0;
    }
    const removed = await this.repo.deleteMany({
      token: { inArray: unique },
    });
    return removed.length;
  }

  /**
   * Remove every device row belonging to `userId`. Call from
   * `user:delete:before` alongside `NotificationInboxService.deleteForUser`.
   */
  public async deleteForUser(userId: string): Promise<number> {
    const removed = await this.repo.deleteMany({ userId: { eq: userId } });
    return removed.length;
  }
}
