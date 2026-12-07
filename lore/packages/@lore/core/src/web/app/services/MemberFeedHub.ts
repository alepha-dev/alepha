import { $inject } from "alepha";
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
 * The socket stays open in a hidden tab (a hibernating Durable Object costs
 * nothing while idle) and the handlers run, but a handler that wants fresh
 * data calls {@link refresh} rather than invalidating a query itself: in a
 * hidden tab the key is only marked, and invalidated when the tab is
 * visible again, the way `runEvery` skips hidden tabs. An invalidation
 * would refetch every mounted query at once.
 */
export class MemberFeedHub {
  protected readonly queries = $inject(QueryCache);
  protected readonly listeners = new Map<
    string,
    Set<(data: Record<string, unknown>) => void>
  >();
  protected readonly resyncs = new Set<() => void>();
  protected sender?: (frame: MemberFeedFrame) => Promise<void>;
  protected readonly pending = new Map<string, unknown[]>();
  protected watching = false;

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
   * Every reconnection after the first: what the page shows is read again,
   * since a frame sent while the socket was down is never replayed.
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
   * Mark the queries under `key` stale: invalidated now in a visible tab,
   * and only once the tab is visible again in a hidden one.
   */
  public refresh(key: unknown[]): void {
    if (typeof document === "undefined" || !document.hidden) {
      this.queries.invalidate(key);
      return;
    }
    this.pending.set(this.queries.serialize(key), key);
    this.watch();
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
