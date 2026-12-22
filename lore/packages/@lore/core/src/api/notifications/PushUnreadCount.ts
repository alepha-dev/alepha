import { $inject } from "alepha";
import { NotificationInboxService } from "alepha/api/notifications";

/**
 * The number a push puts on the app's icon (#Q6157): what the member has not
 * read in their inbox, across every project, as the bell counts it.
 */
export class PushUnreadCount {
  protected readonly inbox = $inject(NotificationInboxService);

  /**
   * `inboxAt`: when the event happened, for a push whose message goes to the
   * inbox too, by another job that may not have filed it yet. It is counted
   * either way, and once.
   */
  public async of(userId: string, inboxAt?: string): Promise<number> {
    const unread = await this.inbox.countUnread(userId);
    if (!inboxAt) {
      return unread;
    }
    const before = await this.inbox.countUnread(userId, { before: inboxAt });
    return Math.max(unread, before + 1);
  }
}
