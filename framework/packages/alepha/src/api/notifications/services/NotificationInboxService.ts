import { $inject, Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository, type PgQueryWhere } from "alepha/orm";

import { notificationInboxEntity } from "../entities/notificationInboxEntity.ts";

/**
 * The writes over `notification_inbox` that belong to nobody's request.
 *
 * The channel writes messages and the controller reads them; these are the
 * housekeeping paths, and they are here rather than on either because each
 * is called by something outside the notification flow entirely: an hourly
 * cron, whatever hook an app runs when it deletes an account, and an app
 * page that is itself what a message announced.
 */
export class NotificationInboxService {
  protected readonly alepha = $inject(Alepha);
  protected readonly repo = $repository(notificationInboxEntity);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly log = $logger();

  /**
   * Tell listeners an account's inbox changed (`notification:inbox:changed`).
   *
   * Best effort: the write it reports has already happened, so a listener
   * that throws is logged and never fails it.
   */
  public async emitChanged(
    event: NotificationInboxChangedEvent,
  ): Promise<void> {
    try {
      await this.alepha.events.emit("notification:inbox:changed", event, {
        catch: true,
      });
    } catch (error) {
      this.log.warn("notification:inbox:changed listener failed", {
        userId: event.userId,
        action: event.action,
        error,
      });
    }
  }

  /**
   * How many messages an account has not read, optionally within one scope,
   * or filed before a moment.
   */
  public async countUnread(
    userId: string,
    options: { scope?: string; before?: string } = {},
  ): Promise<number> {
    return await this.repo.count({
      userId: { eq: userId },
      readAt: { isNull: true },
      ...(options.scope !== undefined ? { scope: { eq: options.scope } } : {}),
      ...(options.before !== undefined
        ? { createdAt: { lt: options.before } }
        : {}),
    });
  }

  /**
   * Delete **read** messages older than the cutoff, in one bounded batch.
   *
   * ⚠️ Read only. An unread message is the whole point of the feature: it
   * waited for you, and a sweep that removes it before you looked has
   * deleted the thing the product exists to deliver. The consequence is
   * written on the entity: an unread inbox is unbounded for an account that
   * never opens it, and if that ever matters the fix is a second, much
   * longer window for unread rows, never a shorter one for read.
   *
   * Cutoff is on `createdAt`, the message's own age, which is the same clock
   * the receipt sweep next door uses.
   *
   * Bounded exactly like the receipt sweep: select ids with a cap, then
   * delete by id. An unbounded `DELETE ... WHERE created_at < ?` over a
   * table that grows with every mention is the one statement that can time
   * an hourly D1 cron out.
   */
  public async purge(cutoff: string, limit = 5_000): Promise<number> {
    const expired = await this.repo.findMany({
      where: { readAt: { isNotNull: true }, createdAt: { lt: cutoff } },
      columns: ["id"],
      limit,
    });

    if (expired.length === 0) {
      return 0;
    }

    await this.repo.deleteMany({ id: { inArray: expired.map((r) => r.id) } });
    return expired.length;
  }

  /**
   * Mark read every unread message of one account that points at `href`,
   * optionally within one scope.
   *
   * For an app whose page IS what a message announces: a chat room read on
   * screen has read the mentions that link to it, and the inbox should say
   * so without the reader opening each one. Returns how many it marked.
   */
  public async markReadByHref(
    userId: string,
    href: string,
    options: { scope?: string } = {},
  ): Promise<number> {
    const updated = await this.repo.updateMany(
      {
        userId: { eq: userId },
        href: { eq: href },
        readAt: { isNull: true },
        ...(options.scope !== undefined
          ? { scope: { eq: options.scope } }
          : {}),
      },
      { readAt: this.dateTime.nowISOString() },
    );
    if (updated.length > 0) {
      await this.emitChanged({
        userId,
        action: "readByHref",
        scope: options.scope,
        count: updated.length,
        href,
      });
    }
    return updated.length;
  }

  /**
   * Take the body out of every message written from one of `sources`, in
   * whoever's inbox: what it quoted was deleted. The message itself stays,
   * with its title and its read state. Returns how many it cleared.
   *
   * ⚠️ A message still on its way is filed after this and keeps its body: an
   * app that must catch it listens to `notification:inbox:changed` with the
   * action `created`, which names the `source`, and clears it again.
   */
  public async clearBySource(sources: readonly string[]): Promise<number> {
    if (sources.length === 0) return 0;
    return await this.clear({ source: { inArray: [...sources] } });
  }

  /**
   * Take the body out of every message of one scope that names a `source`,
   * in whoever's inbox: the scope went, with all its messages quote. One that
   * names none quotes nothing, and keeps its body. Returns how many it
   * cleared.
   */
  public async clearByScope(scope: string): Promise<number> {
    return await this.clear({
      scope: { eq: scope },
      source: { isNotNull: true },
    });
  }

  /**
   * Empty the bodies `where` selects, then tell each account, once an open
   * transaction has committed: a listener must not find the text still there.
   */
  protected async clear(
    where: PgQueryWhere<typeof notificationInboxEntity.schema>,
  ): Promise<number> {
    const quoting = { ...where, body: { isNotNull: true } } as typeof where;
    const counts = await this.repo.aggregate({
      select: { userId: true, id: { count: true } },
      where: quoting,
      groupBy: ["userId"],
    });
    if (counts.length === 0) return 0;
    const cleared = await this.repo.updateMany(quoting, { body: null });
    await this.repo.provider.afterCommit(async () => {
      for (const { userId, id } of counts) {
        await this.emitChanged({ userId, action: "cleared", count: id.count });
      }
    });
    return cleared.length;
  }

  /**
   * Remove everything belonging to one account.
   *
   * ⚠️ **An app has to call this itself.** `userId` is a bare uuid with no
   * foreign key, so nothing cascades: this module imports nothing from
   * `alepha/api/users` and has no table to point at. `alepha/api/users`
   * emits `user:delete:before`, which is the seam.
   *
   * Run it **after** whatever refusal that handler already performs. A
   * separate handler that deletes first can wipe the inbox of an account
   * whose deletion is then refused, and cross-handler ordering is not
   * something to reason about twice.
   */
  public async deleteForUser(userId: string): Promise<number> {
    const removed = await this.repo.deleteMany({ userId: { eq: userId } });
    return removed.length;
  }
}

/**
 * What `notification:inbox:changed` carries: whose inbox, and what happened
 * to it. A listener that needs the unread total reads it, since several
 * writes may race.
 */
export interface NotificationInboxChangedEvent {
  userId: string;
  /**
   * `created`: a message was filed. `read`: one was marked read.
   * `readAll`: "mark all read", optionally within `scope`. `readByHref`:
   * `NotificationInboxService.markReadByHref`. `cleared`:
   * `NotificationInboxService.clearBySource` or `clearByScope`.
   */
  action: "created" | "read" | "readAll" | "readByHref" | "cleared";
  scope?: string;
  /**
   * How many messages changed.
   */
  count?: number;
  template?: string;
  href?: string;
  /**
   * What a `created` message was written from, when its template says.
   */
  source?: string;
}
