import { type Infer, z } from "alepha";

/**
 * The `kind` of a live feed frame saying a member's inbox changed.
 */
export const INBOX_CHANGED = "inbox.changed";

/**
 * The `data` of an {@link INBOX_CHANGED} frame: the member's unread total
 * across every scope, read after the write, so a tab sets its bell, tab
 * badge and dock from it without a request, hidden or not. The rest says
 * what happened, for a page that cares (an open inbox list).
 */
export const inboxFeedFrameSchema = z.object({
  unreadCount: z.integer(),
  action: z.enum(["created", "read", "readAll", "readByHref", "cleared"]),
  scope: z.text().optional(),
  template: z.text().optional(),
  href: z.text().optional(),
  /**
   * The message rings (#Q5897): somebody asked to be told of this one thing.
   * The rest of the inbox stays silent.
   */
  chime: z.boolean().optional(),
});

export type InboxFeedFrame = Infer<typeof inboxFeedFrameSchema>;
