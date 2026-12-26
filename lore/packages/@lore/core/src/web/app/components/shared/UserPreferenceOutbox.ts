import { localStorageDataTableStorage } from "@alepha/ui/table";
import { HttpError } from "alepha/server";

import { UserPreferenceChanges } from "../../../../api/schemas/UserPreferenceChanges.ts";
import type { UserPreferenceChange } from "../../../../api/schemas/userPreferenceChangeSchema.ts";

/**
 * A change kept in this browser until the server holds it.
 */
export interface UnsavedCopy {
  suffix: string;
  change: UserPreferenceChange;
}

/**
 * The changes of one user preference the server does not hold yet (#Q6381),
 * sent one request at a time so they land in the order they were made.
 *
 * It outlives the table that made them (the flush on unmount and on a hidden
 * page), which is why a save is a plain client call and not a `useAction`,
 * aborted on unmount. A failure is never toasted: the table keeps working on
 * what it holds. It is retried once, together with whatever changed since,
 * and then waits for the next change or the next mount.
 */
export class UserPreferenceOutbox {
  /**
   * How long a burst of writes (typing in the search, dragging a column)
   * waits before it is saved, as one request.
   */
  protected static readonly SAVE_DELAY_MS = 500;

  /**
   * How long a failed save waits before its one retry.
   */
  protected static readonly RETRY_DELAY_MS = 5_000;

  /**
   * Where the unsaved changes wait in this browser, beside the table's own
   * facets in `localStorage` (and not one of them, so never carried over as
   * one). A save is debounced, and a page that navigates away, reloads or
   * closes cancels the request it was flushing; without this copy the change
   * would be lost.
   *
   * One copy per outbox, under a suffix of its own: tabs share this storage,
   * and one that saves must not clear what another has not.
   */
  protected static readonly UNSAVED_SUFFIX = "unsavedChange";

  /**
   * The outboxes with something to send, by preference key: a table mounted
   * again right after it unmounted takes over the one it left.
   */
  protected static readonly active = new Map<string, UserPreferenceOutbox>();

  protected readonly key: string;
  protected readonly save: (change: UserPreferenceChange) => Promise<unknown>;
  protected pending?: UserPreferenceChange;
  protected sent?: UserPreferenceChange;
  protected sending?: Promise<boolean>;
  protected timer?: ReturnType<typeof setTimeout>;
  protected retried = false;
  protected readonly copySuffix = `${UserPreferenceOutbox.UNSAVED_SUFFIX}.${Math.random().toString(36).slice(2)}`;

  protected constructor(
    key: string,
    save: (change: UserPreferenceChange) => Promise<unknown>,
  ) {
    this.key = key;
    this.save = save;
  }

  public static of(
    key: string,
    save: (change: UserPreferenceChange) => Promise<unknown>,
  ): UserPreferenceOutbox {
    return (
      UserPreferenceOutbox.active.get(key) ??
      new UserPreferenceOutbox(key, save)
    );
  }

  /**
   * Resolves once nothing is being sent for `key`, the saves queued behind
   * the one under way included.
   */
  public static async settled(key: string): Promise<void> {
    for (;;) {
      const sending = UserPreferenceOutbox.active.get(key)?.sending;
      if (!sending) return;
      await sending;
      // The flush that waited on it sends its own first.
      await Promise.resolve();
    }
  }

  /**
   * The changes other pages left in this browser without saving them, each
   * with the suffix it is kept under.
   */
  public static readUnsaved(key: string): UnsavedCopy[] {
    if (typeof window === "undefined") return [];
    const prefix = `${key}.`;
    let suffixes: string[] = [];
    try {
      suffixes = Object.keys(window.localStorage)
        .filter((it) =>
          it.startsWith(`${prefix}${UserPreferenceOutbox.UNSAVED_SUFFIX}.`),
        )
        .map((it) => it.slice(prefix.length));
    } catch {
      // localStorage may be unavailable (private mode). Nothing was kept.
    }
    return suffixes.flatMap((suffix) => {
      const change = localStorageDataTableStorage.read(key, suffix);
      return change !== null &&
        typeof change === "object" &&
        !Array.isArray(change)
        ? [{ suffix, change }]
        : [];
    });
  }

  /**
   * Everything recorded that the server has not answered for.
   */
  public unsaved(): UserPreferenceChange | undefined {
    return UserPreferenceChanges.merge(this.sent, this.pending);
  }

  /**
   * Keep a change, and save it after a short quiet.
   */
  public record(change: UserPreferenceChange): void {
    this.pending = UserPreferenceChanges.merge(this.pending, change);
    this.retried = false;
    this.keepCopy();
    this.flushIn(UserPreferenceOutbox.SAVE_DELAY_MS);
  }

  /**
   * Take over the changes other pages left, and `change` with them: from here
   * this outbox keeps and saves them. A copy its page changed since it was
   * read stays that page's.
   */
  public adopt(change: UserPreferenceChange, copies: UnsavedCopy[]): void {
    this.record(change);
    for (const copy of copies) {
      if (copy.suffix === this.copySuffix) continue;
      const stored = localStorageDataTableStorage.read(this.key, copy.suffix);
      if (JSON.stringify(stored) !== JSON.stringify(copy.change)) continue;
      localStorageDataTableStorage.write(this.key, copy.suffix, undefined);
    }
  }

  /**
   * Save what is pending now, after the request under way. Answers whether
   * the server holds everything recorded so far.
   */
  public async flush(): Promise<boolean> {
    this.stopTimer();
    if (this.sending) {
      await this.sending;
      return this.flush();
    }
    if (!this.pending) return true;
    UserPreferenceOutbox.active.set(this.key, this);
    this.sent = this.pending;
    this.pending = undefined;
    this.sending = this.send(this.sent);
    return this.sending;
  }

  protected async send(change: UserPreferenceChange): Promise<boolean> {
    let saved = false;
    try {
      await this.save(change);
      saved = true;
    } catch (error) {
      this.pending = UserPreferenceChanges.merge(
        error instanceof HttpError && error.status === 400
          ? this.withoutRefused(change)
          : change,
        this.pending,
      );
    }
    this.sent = undefined;
    this.sending = undefined;
    this.keepCopy();
    if (this.pending && !this.timer && !this.retried) {
      this.flushIn(UserPreferenceOutbox.RETRY_DELAY_MS, true);
    }
    if (!this.timer) UserPreferenceOutbox.active.delete(this.key);
    return saved;
  }

  /**
   * What is left to send of a change the server refuses, past the size a
   * preference may have: kept whole, it would hold back every later one with
   * it. The named entries are what grows, so they go and the rest is tried
   * again; a change without any goes whole.
   */
  protected withoutRefused(
    change: UserPreferenceChange,
  ): UserPreferenceChange | undefined {
    const { entries, ...rest } = change;
    return entries && (rest.set || rest.unset) ? rest : undefined;
  }

  protected flushIn(delay: number, retry = false): void {
    this.stopTimer();
    UserPreferenceOutbox.active.set(this.key, this);
    this.timer = setTimeout(() => {
      this.retried = retry;
      void this.flush();
    }, delay);
  }

  protected stopTimer(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  /**
   * Keep the copy in this browser in step with what is not saved.
   */
  protected keepCopy(): void {
    localStorageDataTableStorage.write(
      this.key,
      this.copySuffix,
      this.unsaved(),
    );
  }
}
