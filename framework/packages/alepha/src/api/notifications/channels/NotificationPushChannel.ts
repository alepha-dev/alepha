import { $inject, AlephaError } from "alepha";
import { $logger } from "alepha/logger";

import type { NotificationDevicePlatform } from "../entities/notificationDeviceEntity.ts";
import type { NotificationChannels } from "../primitives/$notification.ts";
import { NotificationInboxRecipientProvider } from "../providers/NotificationInboxRecipientProvider.ts";
import {
  PushProvider,
  PushTokenInvalidError,
} from "../providers/PushProvider.ts";
import type { NotificationPayload } from "../schemas/notificationPayloadSchema.ts";
import { NotificationDeviceService } from "../services/NotificationDeviceService.ts";
import {
  NotificationChannel,
  type NotificationRendered,
  type NotificationRenderInput,
} from "./NotificationChannel.ts";

export type NotificationPushMessage = NonNullable<
  NotificationChannels<any>["push"]
>;

export interface NotificationPushDeviceTarget {
  token: string;
  platform: NotificationDevicePlatform;
}

export interface NotificationPushRendered extends NotificationRendered {
  userId: string;
  title: string;
  href?: string;
  data?: Record<string, string>;
  badge?: number;
  sound?: string;
  devices: NotificationPushDeviceTarget[];
}

/**
 * Push notification channel (`channel = "push"`).
 *
 * Delivers to every active device registered for the recipient in
 * `notification_devices`. Reuses {@link NotificationInboxRecipientProvider} to
 * map `contact` (e.g. email) to `userId`, so apps that already provide an
 * inbox recipient resolver get push resolution for free.
 *
 * When a user has no registered devices, `unavailable()` returns
 * `no-push-devices`, writing a clean `skipped` receipt with zero retries.
 * When a single device token is reported invalid (`PushTokenInvalidError`),
 * that token row is deleted immediately without suppressing the user's other
 * devices.
 */
export class NotificationPushChannel extends NotificationChannel<
  NotificationPushMessage,
  NotificationPushRendered
> {
  protected readonly log = $logger();
  protected readonly recipients = $inject(NotificationInboxRecipientProvider);
  protected readonly devices = $inject(NotificationDeviceService);
  protected readonly pushProvider = $inject(PushProvider);

  public readonly channel = "push";
  public readonly addressable = true;

  public override providerName(): string {
    return this.pushProvider.constructor.name;
  }

  public override async unavailable(payload: NotificationPayload) {
    const contact = this.requireContact(payload);
    const user = await this.recipients.resolve(this.normalize(contact));
    if (!user) {
      return { reason: "unresolved-recipient", recipient: contact };
    }
    const list = await this.devices.listForUser(user.userId);
    if (list.length === 0) {
      return { reason: "no-push-devices", recipient: contact };
    }
    return undefined;
  }

  public async render(
    input: NotificationRenderInput<NotificationPushMessage>,
  ): Promise<NotificationPushRendered> {
    const { message: push, variables, payload } = input;
    const contact = this.requireContact(payload);

    const user = await this.recipients.resolve(this.normalize(contact));
    if (!user) {
      throw new AlephaError(
        `Notification "${payload.template}" has no push recipient for "${contact}".`,
      );
    }

    const list = await this.devices.listForUser(user.userId);
    const title = await this.value(push.title, variables);
    const body = push.body ? await this.value(push.body, variables) : null;
    const href = push.href ? await this.value(push.href, variables) : undefined;
    const data = push.data
      ? typeof push.data === "function"
        ? await push.data(variables)
        : push.data
      : undefined;
    const badge =
      push.badge !== undefined
        ? typeof push.badge === "function"
          ? await push.badge(variables, { userId: user.userId })
          : push.badge
        : undefined;

    return {
      recipient: contact,
      subject: title,
      body,
      userId: user.userId,
      title,
      href,
      data,
      badge,
      sound: push.sound,
      devices: list.map((d) => ({ token: d.token, platform: d.platform })),
    };
  }

  public async send(rendered: NotificationPushRendered) {
    const staleTokens: string[] = [];
    const messageIds: string[] = [];
    let lastError: unknown;
    let delivered = 0;

    for (const device of rendered.devices) {
      try {
        const res = await this.pushProvider.send({
          token: device.token,
          platform: device.platform,
          title: rendered.title,
          body: rendered.body ?? undefined,
          href: rendered.href,
          data: rendered.data,
          badge: rendered.badge,
          sound: rendered.sound,
        });
        delivered++;
        if (res.messageId) {
          messageIds.push(res.messageId);
        }
      } catch (error) {
        if (error instanceof PushTokenInvalidError) {
          staleTokens.push(device.token);
          this.log.info("Pruning invalid push device token", {
            userId: rendered.userId,
            platform: device.platform,
          });
        } else {
          lastError = error;
          this.log.warn("Failed to deliver push to device", {
            userId: rendered.userId,
            platform: device.platform,
            error,
          });
        }
      }
    }

    if (staleTokens.length > 0) {
      await this.devices.deleteByTokens(staleTokens);
    }

    // If nothing succeeded and at least one device failed with a transient error
    // (not just stale tokens), rethrow so the job retries.
    if (delivered === 0 && lastError !== undefined) {
      throw lastError;
    }

    return {
      messageId: messageIds.length > 0 ? messageIds.join(",") : undefined,
    };
  }

  protected async value(
    option: string | ((variables: any) => string | Promise<string>),
    variables: Record<string, unknown>,
  ): Promise<string> {
    return typeof option === "function" ? await option(variables) : option;
  }

  protected normalize(contact: string): string {
    return contact.trim().toLowerCase();
  }
}
