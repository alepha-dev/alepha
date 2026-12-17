import { $inject, Alepha } from "alepha";
import { $client } from "alepha/server/links";

import type { ChatMessageController } from "../../../api/controllers/ChatMessageController.ts";
import { chatUnreadAtom } from "../atoms/chatUnreadAtom.ts";

/**
 * Keeps the Chat row's badge current (#E161, #Q3940): one read of the
 * unread counts, at most every half second however many frames arrive.
 */
export class ChatUnread {
  protected readonly alepha = $inject(Alepha);
  protected readonly api = $client<ChatMessageController>();
  protected timer?: ReturnType<typeof setTimeout>;
  protected held = 0;

  /**
   * Hold background badge refreshes while `ChatPage` is mounted and already
   * owns the `getChatUnreadCounts` query. Returns a release callback.
   */
  public hold(): () => void {
    this.held += 1;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = undefined;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.held = Math.max(0, this.held - 1);
    };
  }

  /**
   * Update the sidebar badge atom from an already-fetched unread counts list
   * so `ChatPage` does not issue a second `getChatUnreadCounts` call.
   */
  public setFromItems(
    projectId: number,
    items: ReadonlyArray<{
      notifyLevel: string;
      unread: number;
      mentions: number;
    }>,
  ): void {
    const heard = items.filter((row) => row.notifyLevel !== "muted");
    this.alepha.store.set(chatUnreadAtom, {
      projectId,
      total: heard.reduce((sum, row) => sum + row.unread, 0),
      mentions: heard.reduce((sum, row) => sum + row.mentions, 0),
    });
  }

  public refresh(projectId: number): void {
    clearTimeout(this.timer);
    if (this.held > 0) {
      return;
    }
    // A hidden tab never reads because of a frame (#Q4759): the read waits
    // for the tab to be visible again.
    if (typeof document !== "undefined" && document.hidden) {
      this.pending = projectId;
      if (!this.watching) {
        this.watching = true;
        document.addEventListener("visibilitychange", () => {
          if (document.hidden || this.pending === undefined) return;
          const id = this.pending;
          this.pending = undefined;
          this.refresh(id);
        });
      }
      return;
    }
    this.timer = setTimeout(() => void this.load(projectId), 500);
  }

  protected pending?: number;
  protected watching = false;

  public async load(projectId: number): Promise<void> {
    const counts = await this.fetch(projectId);
    if (counts) this.alepha.store.set(chatUnreadAtom, counts);
  }

  /**
   * The badge's numbers, muted rooms left out; `undefined` when the read
   * failed, or the reader does not read chat here.
   */
  public async fetch(
    projectId: number,
  ): Promise<
    { projectId: number; total: number; mentions: number } | undefined
  > {
    const page = await this.api
      .getChatUnreadCounts({ params: { projectId } })
      .catch(() => undefined);
    if (!page) return undefined;
    const heard = page.items.filter((row) => row.notifyLevel !== "muted");
    return {
      projectId,
      total: heard.reduce((sum, row) => sum + row.unread, 0),
      mentions: heard.reduce((sum, row) => sum + row.mentions, 0),
    };
  }
}
