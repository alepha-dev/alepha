import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { QueryCache } from "alepha/react";

import type { MemberFeedFrame } from "../../../api/schemas/memberFeedFrameSchema.ts";

/**
 * The page's one member feed, shared (#Q4759).
 *
 * `MemberFeedConnection`, mounted once at the layout's root for a signed-in
 * member, holds the socket and publishes here; every package listens by
 * `kind` through `useMemberFeed`. One socket per tab, whatever is open.
 *
 * ## A hidden tab never reads because of a frame
 *
 * The socket stays open in a hidden tab (an idle socket costs almost nothing)
 * and the handlers run, but a handler that wants fresh
 * data calls {@link refresh} rather than invalidating a query itself: in a
 * hidden tab the key is only marked, and invalidated when the tab is
 * visible again, the way `runEvery` skips hidden tabs. An invalidation
 * would refetch every mounted query at once.
 *
 * ## A burst of frames is two reads, not one per frame
 *
 * A job goes through its statuses in a second and pushes a frame at each. The
 * first {@link refresh} of a key reads at once; those that follow within
 * {@link REFRESH_EVERY_MS} are one read at the end of that time (#Q5924).
 */
export class MemberFeedHub {
  /**
   * The least time between two reads of one key.
   */
  public static readonly REFRESH_EVERY_MS = 750;

  protected readonly queries = $inject(QueryCache);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly listeners = new Map<
    string,
    Set<(data: Record<string, unknown>) => void>
  >();
  protected readonly resyncs = new Set<() => void>();
  protected sender?: (frame: MemberFeedFrame) => Promise<void>;
  protected readonly pending = new Map<string, unknown[]>();
  protected watching = false;

  /**
   * The keys read less than {@link REFRESH_EVERY_MS} ago, and whether they
   * were asked for again since.
   */
  protected readonly recent = new Map<string, { again: boolean }>();

  /**
   * Every frame of `kind`. Answers the unsubscribe.
   */
  public on(
    kind: string,
    listener: (data: Record<string, unknown>) => void,
  ): () => void {
    let set = this.listeners.get(kind);
    if (!set) {
      set = new Set();
      this.listeners.set(kind, set);
    }
    set.add(listener);
    return () => set.delete(listener);
  }

  /**
   * Every reconnection, and a first connection that was slow to come: what
   * the page shows is read again, since a frame sent while no socket was open
   * is never replayed.
   */
  public onResync(listener: () => void): () => void {
    this.resyncs.add(listener);
    return () => this.resyncs.delete(listener);
  }

  public publish(frame: MemberFeedFrame): void {
    for (const listener of Array.from(this.listeners.get(frame.kind) ?? [])) {
      listener(frame.data);
    }
  }

  public resync(): void {
    for (const listener of Array.from(this.resyncs)) listener();
  }

  /**
   * Set by the connection while it holds a socket.
   */
  public connect(
    sender: ((frame: MemberFeedFrame) => Promise<void>) | undefined,
  ): void {
    this.sender = sender;
  }

  /**
   * Send a frame if a socket is open; a frame is a hint, so none is queued.
   */
  public send(kind: string, data: Record<string, unknown>): void {
    void this.sender?.({ kind, data }).catch(() => {});
  }

  /**
   * Mark the queries under `key` stale: invalidated now in a visible tab, or
   * a moment later when they just were, and only once the tab is visible
   * again in a hidden one.
   */
  public refresh(key: unknown[]): void {
    if (typeof document === "undefined") {
      this.queries.invalidate(key);
      return;
    }
    const id = this.queries.serialize(key);
    if (document.hidden) {
      this.pending.set(id, key);
      this.watch();
      return;
    }
    const recent = this.recent.get(id);
    if (recent) {
      recent.again = true;
      return;
    }
    const entry = { again: false };
    this.recent.set(id, entry);
    this.queries.invalidate(key);
    this.dateTime.createTimeout(() => {
      this.recent.delete(id);
      if (entry.again) this.refresh(key);
    }, MemberFeedHub.REFRESH_EVERY_MS);
  }

  protected watch(): void {
    if (this.watching) return;
    this.watching = true;
    document.addEventListener("visibilitychange", () => {
      if (document.hidden || this.pending.size === 0) return;
      const keys = Array.from(this.pending.values());
      this.pending.clear();
      for (const key of keys) this.queries.invalidate(key);
    });
  }
}
