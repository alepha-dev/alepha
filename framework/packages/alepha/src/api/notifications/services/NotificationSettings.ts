import { z } from "alepha";
import { $parameter } from "alepha/api/parameters";

/**
 * Runtime-editable settings for the notification module.
 *
 * Its own service rather than a field on `NotificationJobs`, because both
 * the jobs and the sender need to read it and `NotificationJobs` already
 * injects the sender: hanging the parameter off the jobs would close the
 * cycle.
 *
 * The parameter's `name` is unchanged, so values an operator has already
 * stored survive the move.
 */
export class NotificationSettings {
  public readonly parameter = $parameter({
    name: "api.notifications",
    description: "Notification delivery & retention settings.",
    schema: z.object({
      retentionDays: z
        .integer()
        .min(1)
        .describe(
          "Days to keep the outbox rows of sent notifications, successes and failures alike. The jobs module's hourly trim reads it at every tick, so an edit applies without a restart.",
        )
        .meta({
          title: "Sent notifications, in days",
          $control: { group: "Retention" },
        }),
      receiptRetentionDays: z
        .integer()
        .min(1)
        .describe(
          "Days to keep delivery receipts. Longer than the outbox on purpose: a complaint can arrive weeks after the send, and the outbox row is already gone.",
        )
        .meta({
          title: "Delivery receipts, in days",
          $control: { group: "Retention" },
        }),
      inboxRetentionDays: z
        .integer()
        .min(1)
        .describe(
          "Days to keep a READ inbox message. Its own window because a read message is one the reader has already dealt with, and this is how long they might come back looking for it. An unread message is never swept, whatever this says.",
        )
        .meta({
          title: "Read messages, in days",
          $control: { group: "Retention" },
        }),
      storeRenderedBody: z
        .boolean()
        .describe(
          "Keep the rendered HTML on each receipt. Off by default: 90 days of full HTML for every notification is real bytes, and a fan-out over a roster multiplies it.",
        )
        .meta({
          title: "Keep the rendered HTML",
          $control: { group: "Receipts" },
        }),
      maxStoredBodyBytes: z
        .integer()
        .min(0)
        .describe(
          "Cap on a stored body. Anything longer is truncated rather than rejected: a receipt is for an operator to read, not to replay.",
        )
        .meta({
          title: "Largest kept body",
          $control: { group: "Receipts", unit: "bytes" },
        }),
      maxAttachmentCount: z
        .integer()
        .min(0)
        .describe(
          "Most attachments one notification may carry. Providers have their own caps too: Brevo caps the whole request, Cloudflare caps the message.",
        )
        .meta({
          title: "Attachments per notification",
          $control: { group: "Attachments" },
        }),
      maxAttachmentBytes: z
        .integer()
        .min(0)
        .describe(
          "Total attachment bytes one notification may carry, resolved at send time.",
        )
        .meta({
          title: "Total attachment size",
          $control: { group: "Attachments", unit: "bytes" },
        }),
    }),
    default: {
      retentionDays: 7,
      receiptRetentionDays: 90,
      inboxRetentionDays: 90,
      storeRenderedBody: false,
      maxStoredBodyBytes: 64_000,
      maxAttachmentCount: 10,
      maxAttachmentBytes: 10_000_000,
    },
  });

  public get current() {
    return this.parameter.cachedCurrentContent;
  }
}
