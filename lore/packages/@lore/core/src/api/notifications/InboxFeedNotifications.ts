import { $hook, $inject } from "alepha";
import { notificationInboxEntity } from "alepha/api/notifications";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import {
  INBOX_CHANGED,
  type InboxFeedFrame,
} from "../schemas/inboxFeedFrameSchema.ts";
import { MemberFeed } from "../services/MemberFeed.ts";

/**
 * Pushes a member's unread inbox total to their open tabs whenever their
 * inbox changes (`notification:inbox:changed`), as an `inbox.changed` live
 * frame: the bell, the tab badge and the dock follow in real time on every
 * page, a hidden tab included, without polling.
 *
 * The total, never a delta: one indexed count after the write, so a lost
 * frame never leaves a tab drifting. Two writes racing may deliver their
 * frames out of order; the next frame, or the count read again on focus,
 * puts the tab right.
 *
 * Best effort: the write is already in the database, and a tab that missed
 * the frame reads the count again on reconnect and on focus.
 */
export class InboxFeedNotifications {
  protected readonly feed = $inject(MemberFeed);
  protected readonly inbox = $repository(notificationInboxEntity);
  protected readonly log = $logger();

  /**
   * The templates whose messages ring in the reader's open tabs (#Q5897).
   */
  protected readonly chiming = new Set<string>();

  /**
   * Makes a template's messages ring when they are filed.
   */
  public chimeOn(template: string): void {
    this.chiming.add(template);
  }

  protected readonly onInboxChanged = $hook({
    on: "notification:inbox:changed",
    handler: async (event) => {
      try {
        const unreadCount = await this.inbox.count({
          userId: { eq: event.userId },
          readAt: { isNull: true },
        });
        const data: InboxFeedFrame = {
          unreadCount,
          action: event.action,
          ...(event.scope !== undefined ? { scope: event.scope } : {}),
          ...(event.template !== undefined ? { template: event.template } : {}),
          ...(event.href !== undefined ? { href: event.href } : {}),
          ...(event.action === "created" &&
          event.template !== undefined &&
          this.chiming.has(event.template)
            ? { chime: true }
            : {}),
        };
        await this.feed.emit([event.userId], { kind: INBOX_CHANGED, data });
      } catch (error) {
        this.log.warn("The live unread count was not sent", {
          action: event.action,
          error,
        });
      }
    },
  });
}
