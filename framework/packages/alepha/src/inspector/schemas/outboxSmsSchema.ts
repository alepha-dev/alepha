import { z } from "alepha";

/**
 * One message of the local SMS outbox, as `GET /sms` serves it.
 */
export const outboxSmsSchema = z.object({
  /**
   * The outbox file's name: stable, so one message can be read back by it.
   */
  id: z.text({ size: "long" }),
  to: z.text(),
  message: z.string(),
  sentAt: z.text(),
});
