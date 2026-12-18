import { z } from "alepha";

/**
 * One message of the local email outbox, as `GET /emails` serves it.
 */
export const outboxEmailSchema = z.object({
  /**
   * The outbox file's name: stable, so one message can be read back by it.
   */
  id: z.text({ size: "long" }),
  to: z.text(),
  subject: z.text(),
  body: z.string(),
  /**
   * The plain-text alternative, when the sender gave one.
   */
  text: z.string().optional(),
  sentAt: z.text(),
});
