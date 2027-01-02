import { MemberFeedHub } from "@lore/core/web";
import { $hook, $inject } from "alepha";
import { DateTimeProvider, type Timeout } from "alepha/datetime";

import { ChatFeedKind } from "../../../schemas/index.ts";

/**
 * Reads a project's room list and its unread counts again, once for a burst
 * of chat frames or of the member's own changes.
 *
 * A service that listens to the feed itself, and not the page (#Q6920).
 * Going from `/chat` to a room mounts the Chat page anew, a moment after the
 * click on a slow device, and a wait the page held was dropped with it. The
 * page that followed found the list still fresh, so a member just removed
 * from a private room kept it, and its messages, on screen. A frame that
 * came while the member was on a page of another project, or of none, was
 * lost the same way.
 */
export class ChatRoomLists {
  /**
   * How long after the last change the lists are read.
   */
  public static readonly REFRESH_AFTER_MS = 500;

  protected readonly feed = $inject(MemberFeedHub);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * The pending reads, by project; under `undefined`, every project's.
   */
  protected readonly timers = new Map<number | undefined, Timeout>();

  protected readonly onStart = $hook({
    on: "start",
    handler: () => {
      this.feed.on(ChatFeedKind.CHAT, (frame) => {
        if (frame.type !== "typing") this.refresh(Number(frame.projectId));
      });
      // What was sent while the socket was down is never replayed.
      this.feed.onResync(() => this.refresh());
    },
  });

  /**
   * Ask for both lists of `projectId`, or of every project. With no page
   * reading them, they are only forgotten: the next page that opens reads
   * them.
   */
  public refresh(projectId?: number): void {
    const waiting = this.timers.get(projectId);
    if (waiting) this.dateTime.clearTimeout(waiting);
    this.timers.set(
      projectId,
      this.dateTime.createTimeout(() => {
        this.timers.delete(projectId);
        const scope = projectId === undefined ? [] : [projectId];
        this.feed.refresh(["chat-rooms", ...scope]);
        this.feed.refresh(["chat-unread", ...scope]);
      }, ChatRoomLists.REFRESH_AFTER_MS),
    );
  }
}
