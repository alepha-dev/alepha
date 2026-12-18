import { $inject, Alepha } from "alepha";
import { BackgroundTaskProvider } from "alepha/background";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import {
  $repository,
  DbConflictError,
  DbEntityNotFoundError,
} from "alepha/orm";
import { HttpError } from "alepha/server";

import {
  type GitHubDelivery,
  githubDeliveries,
} from "../entities/githubDeliveries.ts";
import { githubRedeliveries } from "../entities/githubRedeliveries.ts";
import type { ProjectRepository } from "../entities/projectRepositories.ts";
import { GitHubClient } from "./GitHubClient.ts";
import { GitHubText } from "./GitHubText.ts";
import { GitHubWebhookHandlers } from "./GitHubWebhookHandlers.ts";
import { ProjectRepositoryService } from "./ProjectRepositoryService.ts";

/**
 * What the endpoint answers for a delivery whose signature passed.
 */
export type GitHubStoreAnswer = "accepted" | "duplicate" | "dropped";

/**
 * A stored delivery's life (#Q4364, epic #E177): stored before it is
 * answered, handled in the background, retried by a sweep, and asked again
 * of GitHub when Lore never stored it.
 *
 * ## Store, then answer
 *
 * {@link store} inserts the row under GitHub's GUID: that insert is the
 * dedupe, and a GUID already present is a duplicate, acknowledged and not
 * handled. The endpoint answers 202 at once and hands the row to
 * `BackgroundTaskProvider.defer`: fire and forget,
 * so {@link sweep} picks up a row left `pending` for more than a minute and
 * retries a `failed` one, up to {@link MAX_ATTEMPTS}.
 *
 * ## Dispatch
 *
 * {@link handle} resolves the repository's numeric id to its project
 * (`ProjectRepositoryService.byRepositoryId`) and runs every handler the
 * event registered (`GitHubWebhookHandlers`). A repository-scoped event of a
 * repository no project holds is `dropped`. A handler must be idempotent.
 *
 * ## Redelivery
 *
 * GitHub does not retry a failed delivery by itself. {@link redeliver} reads
 * the App's recent deliveries and asks GitHub to redeliver each one that did
 * not get a 2xx and whose GUID Lore never stored, once per GUID.
 */
export class GitHubDeliveryService {
  public static readonly MAX_ATTEMPTS = 5;

  /**
   * Bodies above this are acknowledged and dropped (GitHub caps at 25 MB).
   */
  public static readonly MAX_BYTES = 1_048_576;

  /**
   * How long a delivery is kept: three days, the window GitHub lists its own
   * deliveries for. Past it `redeliver()` never asks about a GUID, so the row
   * guards nothing.
   */
  public static readonly KEEP_MS = 3 * 24 * 3_600_000;

  /**
   * Maximum queued deliveries retried in one {@link sweep} tick.
   */
  public static readonly SWEEP_BATCH_SIZE = 50;

  /**
   * Rows one sweep prunes, both tables together: keeps a backlog draining over
   * bounded sweeps rather than one huge statement.
   */
  public static readonly PRUNE_MAX_PER_TICK = 900;

  /**
   * How old a `pending` row must be before the sweep takes it: the deferred
   * handling is given its minute first.
   */
  public static readonly PENDING_GRACE_MS = 60_000;

  /**
   * Maximum deferred deliveries handled concurrently per process (#Q5593):
   * prevents a webhook burst from spawning dozens of simultaneous handlers that
   * saturate the database pool and starve incoming `store()` inserts.
   */
  public static readonly DEFER_CONCURRENCY = 4;

  protected readonly log = $logger();
  protected static readonly PRUNE_BATCH_SIZE = 1_000;

  protected readonly alepha = $inject(Alepha);
  protected readonly rows = $repository(githubDeliveries);
  protected readonly asks = $repository(githubRedeliveries);
  protected readonly handlers = $inject(GitHubWebhookHandlers);
  protected readonly repositories = $inject(ProjectRepositoryService);
  protected readonly client = $inject(GitHubClient);
  protected readonly text = $inject(GitHubText);
  protected readonly background = $inject(BackgroundTaskProvider);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly decoder = new TextDecoder();
  protected readonly pendingIds: string[] = [];
  protected activeDeferred = 0;

  /**
   * Stores a verified delivery, then defers its handling.
   */
  async store(input: {
    delivery: string;
    event: string;
    body: Uint8Array;
    raw?: string;
  }): Promise<GitHubStoreAnswer> {
    const now = this.dateTime.nowISOString();
    const oversized = input.body.byteLength > GitHubDeliveryService.MAX_BYTES;
    const raw = oversized ? "" : (input.raw ?? this.decode(input.body));
    const payload = oversized ? undefined : this.parse(raw);
    const installation = this.text.object(payload?.installation);
    const repository = this.text.object(payload?.repository);
    const repositoryId = this.text.integer(repository?.id);
    const status = oversized || !payload ? "dropped" : "pending";
    const id = input.delivery.slice(0, 64);
    try {
      await this.rows.create({
        id,
        event: input.event.slice(0, 64),
        ...(payload && this.text.text(payload.action, 64)
          ? { action: this.text.text(payload.action, 64) }
          : {}),
        ...(this.text.integer(installation?.id) !== undefined
          ? { installationId: this.text.integer(installation?.id) }
          : {}),
        ...(repositoryId !== undefined ? { repositoryId } : {}),
        ...(this.text.text(repository?.full_name, 201)
          ? { repository: this.text.text(repository?.full_name, 201) }
          : {}),
        status,
        attempts: 0,
        ...(oversized ? { lastError: "Body over 1 MB" } : {}),
        ...(!oversized && !payload ? { lastError: "Body is not JSON" } : {}),
        ...(status === "pending" ? { payload: raw } : {}),
        receivedAt: now,
      });
    } catch (error) {
      if (error instanceof DbConflictError) return "duplicate";
      throw error;
    }
    if (status === "dropped") return "dropped";
    this.enqueueDeferred(id);
    return "accepted";
  }

  protected decode(body: Uint8Array): string {
    return this.decoder.decode(body);
  }

  /**
   * Enqueues `id` for deferred handling under a bounded concurrency pool,
   * running each delivery in its own isolated async context so bursts neither
   * leak request/delivery context across deliveries nor flood the DB pool, and
   * stopping cleanly on app shutdown so queued rows stay `pending` for `sweep`
   * (#Q5593).
   */
  protected enqueueDeferred(id: string): void {
    if (this.alepha.context.appSignal.aborted) {
      return;
    }
    this.pendingIds.push(id);
    if (this.activeDeferred >= GitHubDeliveryService.DEFER_CONCURRENCY) {
      return;
    }
    this.activeDeferred += 1;
    this.background.defer(async () => {
      try {
        while (this.pendingIds.length > 0) {
          if (this.alepha.context.appSignal.aborted) {
            this.pendingIds.length = 0;
            break;
          }
          const nextId = this.pendingIds.shift()!;
          await this.alepha.context.runIsolated(async () => {
            try {
              await this.handle(nextId);
            } catch (error) {
              this.log.warn("Deferred GitHub delivery failed", {
                delivery: nextId,
                error,
              });
            }
          });
        }
      } finally {
        this.activeDeferred -= 1;
      }
    });
  }

  /**
   * Handles one stored delivery: idempotent, and safe to run twice.
   */
  async handle(id: string): Promise<GitHubDelivery["status"] | undefined> {
    const [row] = await this.rows.findMany({
      where: { id: { eq: id } },
      limit: 1,
    });
    if (!row) return undefined;
    return await this.handleRow(row);
  }

  /**
   * Handles an already-loaded delivery row. {@link sweep} passes the rows it
   * selected and a per-sweep repository memo so it neither re-reads each row
   * nor re-reads the same repository connection for every delivery (#Q5351).
   */
  protected async handleRow(
    row: GitHubDelivery,
    connections?: Map<number, ProjectRepository | undefined>,
  ): Promise<GitHubDelivery["status"]> {
    if (row.status === "handled" || row.status === "dropped") {
      return row.status;
    }
    const now = this.dateTime.nowMillis();
    if (
      row.status === "handling" &&
      Date.parse(row.handledAt ?? "") >
        now - GitHubDeliveryService.PENDING_GRACE_MS
    ) {
      return "handling";
    }
    const attempts = row.attempts + 1;
    // The claim, on the state this run read: the deferred task, the sweep
    // and a direct call can reach one delivery together. The loser leaves it
    // to the winner.
    try {
      await this.rows.updateOne(
        {
          id: { eq: row.id },
          status: { eq: row.status },
          attempts: { eq: row.attempts },
        },
        {
          status: "handling",
          attempts,
          handledAt: new Date(now).toISOString(),
        },
      );
    } catch (error) {
      if (error instanceof DbEntityNotFoundError) return "handling";
      throw error;
    }
    const payload = row.payload ? this.parse(row.payload) : undefined;
    if (!payload) {
      await this.finish(row, "dropped", attempts, "No payload");
      return "dropped";
    }
    const handlers = this.handlers.handlersOf(row.event);
    if (handlers.length === 0) {
      await this.finish(row, "dropped", attempts);
      return "dropped";
    }
    let connection: ProjectRepository | undefined;
    if (this.handlers.projectScoped(row.event)) {
      if (row.repositoryId !== undefined) {
        if (connections?.has(row.repositoryId)) {
          connection = connections.get(row.repositoryId);
        } else {
          connection = await this.repositories.byRepositoryId(
            this.repositories.githubKey(row.repositoryId),
          );
          connections?.set(row.repositoryId, connection);
        }
      }
      if (!connection) {
        await this.finish(
          row,
          "dropped",
          attempts,
          "No project holds this repository",
        );
        return "dropped";
      }
    }
    try {
      for (const handler of handlers) {
        await handler.handle({
          delivery: row.id,
          event: row.event,
          ...(row.action ? { action: row.action } : {}),
          ...(row.installationId !== undefined
            ? { installationId: row.installationId }
            : {}),
          payload,
          ...(connection ? { connection } : {}),
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log.warn("GitHub delivery failed", {
        delivery: row.id,
        event: row.event,
        attempts,
      });
      await this.rows.updateById(row.id, {
        status: "failed",
        attempts,
        lastError: message.slice(0, 500),
        ...(connection ? { projectId: connection.projectId } : {}),
      });
      return "failed";
    } finally {
      // An installation, installation_repositories or repository event may
      // disconnect or rename a cached connection: drop the sweep memo even if
      // a later handler throws, so later rows in the batch see the update.
      if (
        connections &&
        (row.event === "installation" ||
          row.event === "installation_repositories" ||
          row.event === "repository")
      ) {
        connections.clear();
      }
    }
    await this.finish(
      row,
      "handled",
      attempts,
      undefined,
      connection?.projectId,
    );
    return "handled";
  }

  /**
   * Retries what the deferred handling left: `pending` past its grace, and
   * `failed` under the attempt cap. Prunes rows past three days, at most
   * {@link PRUNE_MAX_PER_TICK} a sweep in chunks of {@link PRUNE_BATCH_SIZE}.
   */
  async sweep(): Promise<{ handled: number; pruned: number }> {
    const now = this.dateTime.nowMillis();
    const stale = new Date(
      now - GitHubDeliveryService.PENDING_GRACE_MS,
    ).toISOString();
    const rows = await this.rows.findMany({
      where: {
        or: [
          { status: { eq: "pending" }, receivedAt: { lt: stale } },
          // A run that died holding its claim.
          { status: { eq: "handling" }, handledAt: { lt: stale } },
          {
            status: { eq: "failed" },
            attempts: { lt: GitHubDeliveryService.MAX_ATTEMPTS },
          },
        ],
      },
      limit: GitHubDeliveryService.SWEEP_BATCH_SIZE,
    });
    const connections = new Map<number, ProjectRepository | undefined>();
    let handled = 0;
    for (const row of rows) {
      if ((await this.handleRow(row, connections)) === "handled") handled++;
    }
    const cutoff = new Date(now - GitHubDeliveryService.KEEP_MS).toISOString();
    let pruned = await this.prune(
      GitHubDeliveryService.PRUNE_MAX_PER_TICK,
      (limit) =>
        this.rows.findMany({
          where: { receivedAt: { lt: cutoff } },
          columns: ["id"],
          limit,
        }),
      (ids) => this.rows.deleteMany({ id: { inArray: ids } }),
    );
    pruned += await this.prune(
      GitHubDeliveryService.PRUNE_MAX_PER_TICK - pruned,
      (limit) =>
        this.asks.findMany({
          where: { askedAt: { lt: cutoff } },
          columns: ["id"],
          limit,
        }),
      (ids) => this.asks.deleteMany({ id: { inArray: ids } }),
    );
    return { handled, pruned };
  }

  /**
   * Deletes what `find` returns, a chunk at a time, until it returns less
   * than a chunk or `budget` rows are gone.
   */
  protected async prune(
    budget: number,
    find: (limit: number) => Promise<Array<{ id: string }>>,
    remove: (ids: string[]) => Promise<unknown>,
  ): Promise<number> {
    let deleted = 0;
    while (deleted < budget) {
      const chunk = Math.min(
        GitHubDeliveryService.PRUNE_BATCH_SIZE,
        budget - deleted,
      );
      const rows = await find(chunk);
      if (rows.length === 0) break;
      await remove(rows.map((row) => row.id));
      deleted += rows.length;
      if (rows.length < chunk) break;
    }
    return deleted;
  }

  /**
   * Asks GitHub to redeliver what it could not hand over: each recent
   * delivery without a 2xx, whose GUID Lore never stored and never asked
   * for. One pass reads at most three pages of GitHub's list, batching
   * existence checks, ask inserts, and retryable rollbacks per page so large
   * backlogs and bursts stay under `db.repeated-query` (#Q5532).
   */
  async redeliver(): Promise<number> {
    let cursor: string | undefined;
    let asked = 0;
    for (let page = 0; page < 3; page++) {
      const answer = await this.client.listHookDeliveries(cursor);
      const candidates = this.dedupeFailedDeliveries(answer.deliveries);
      if (candidates.length > 0) {
        asked += await this.redeliverPage(candidates);
      }
      if (!answer.next) break;
      cursor = answer.next;
    }
    return asked;
  }

  /**
   * Filters a page of GitHub hook deliveries to non-redelivery non-2xx rows
   * with valid GUID and numeric delivery id, deduplicating by normalized GUID
   * (first occurrence wins). Malformed rows are skipped with a warning so one
   * bad delivery never aborts the batch (#Q5335, #Q5532).
   */
  protected dedupeFailedDeliveries(
    deliveries: Array<{
      id: string;
      guid?: string;
      status_code: number;
      redelivery?: boolean;
    }>,
  ): Array<{ id: string; guid: string }> {
    const seen = new Set<string>();
    const out: Array<{ id: string; guid: string }> = [];
    for (const it of deliveries) {
      if (it.redelivery || (it.status_code >= 200 && it.status_code < 300)) {
        continue;
      }
      const guid = typeof it.guid === "string" ? it.guid.slice(0, 64) : "";
      const id = String(it.id ?? "");
      if (guid.length === 0 || !/^\d{1,30}$/.test(id)) {
        this.log.warn("Skipped malformed GitHub hook delivery", {
          guid,
          hookDeliveryId: id.slice(0, 40),
        });
        continue;
      }
      if (seen.has(guid)) continue;
      seen.add(guid);
      out.push({ id, guid });
    }
    return out;
  }

  /**
   * Batches existence checks, ask claims, and retryable rollbacks for one
   * page of failed deliveries (#Q5532): preserves per-delivery error
   * isolation (#Q5335) and rolls back `5xx` / `429` / network failures (plus
   * any unattempted claims if interrupted) while keeping `4xx` refusals
   * recorded.
   */
  protected async redeliverPage(
    candidates: Array<{ id: string; guid: string }>,
  ): Promise<number> {
    const guids = candidates.map((it) => it.guid);
    const [storedRows, askedRows] = await Promise.all([
      this.rows.findMany({
        where: { id: { inArray: guids } },
        columns: ["id"],
        limit: guids.length,
      }),
      this.asks.findMany({
        where: { id: { inArray: guids } },
        columns: ["id"],
        limit: guids.length,
      }),
    ]);
    const skip = new Set<string>();
    for (const row of storedRows) skip.add(row.id);
    for (const row of askedRows) skip.add(row.id);

    const fresh = candidates.filter((it) => !skip.has(it.guid));
    if (fresh.length === 0) return 0;

    const claimed = await this.claimRedeliveryAsks(fresh);
    if (claimed.length === 0) return 0;

    let asked = 0;
    const rollbackGuids = new Set<string>();
    const unattempted = new Set(claimed.map((it) => it.guid));
    try {
      for (const delivery of claimed) {
        // One delivery that fails never stops the pass (#Q5335): the next
        // hourly pass asks for it again.
        try {
          await this.client.redeliverHookDelivery(delivery.id);
          asked++;
        } catch (error) {
          // GitHub could not take the ask (a 5xx, a rate limit, the network):
          // forget it, so the next pass asks again. A refusal (any other 4xx)
          // stays asked, or every pass would ask for it again.
          const status = error instanceof HttpError ? error.status : undefined;
          if (status === undefined || status >= 500 || status === 429) {
            rollbackGuids.add(delivery.guid);
          }
          this.log.warn("Hook delivery redelivery failed", {
            guid: delivery.guid,
            hookDeliveryId: delivery.id.slice(0, 40),
            error,
          });
        }
        unattempted.delete(delivery.guid);
      }
    } finally {
      for (const guid of unattempted) rollbackGuids.add(guid);
      if (rollbackGuids.size > 0) {
        await this.asks
          .deleteMany({ id: { inArray: [...rollbackGuids] } })
          .catch(() => undefined);
      }
    }
    return asked;
  }

  /**
   * Claims a page of fresh redelivery asks in one batched insert, retrying
   * once as a batch if a concurrent pass inserted a subset of the GUIDs
   * between our pre-check and the insert (#Q5532).
   */
  protected async claimRedeliveryAsks(
    fresh: Array<{ id: string; guid: string }>,
  ): Promise<Array<{ id: string; guid: string }>> {
    const askedAt = this.dateTime.nowISOString();
    const toRows = (items: Array<{ id: string; guid: string }>) =>
      items.map((it) => ({
        id: it.guid,
        hookDeliveryId: it.id,
        askedAt,
      }));
    try {
      await this.asks.createMany(toRows(fresh));
      return fresh;
    } catch (error) {
      if (!(error instanceof DbConflictError)) throw error;
    }
    const guids = fresh.map((it) => it.guid);
    const existing = await this.asks.findMany({
      where: { id: { inArray: guids } },
      columns: ["id"],
      limit: guids.length,
    });
    const taken = new Set(existing.map((it) => it.id));
    const remaining = fresh.filter((it) => !taken.has(it.guid));
    if (remaining.length === 0) return [];
    try {
      await this.asks.createMany(toRows(remaining));
      return remaining;
    } catch (error) {
      if (!(error instanceof DbConflictError)) throw error;
    }
    const claimed: Array<{ id: string; guid: string }> = [];
    for (const delivery of remaining) {
      try {
        await this.asks.create({
          id: delivery.guid,
          hookDeliveryId: delivery.id,
          askedAt,
        });
        claimed.push(delivery);
      } catch (error) {
        if (error instanceof DbConflictError) continue;
        throw error;
      }
    }
    return claimed;
  }

  /**
   * The last deliveries, newest first, for Admin > GitHub: never a body.
   */
  async recent(limit = 50): Promise<Array<Omit<GitHubDelivery, "payload">>> {
    const rows = await this.rows.findMany({
      orderBy: [{ column: "receivedAt", direction: "desc" }],
      limit,
    });
    return rows.map(({ payload: _payload, ...row }) => row);
  }

  /**
   * When GitHub last reached the endpoint with a signed delivery.
   */
  async lastReceivedAt(): Promise<string | undefined> {
    const [row] = await this.rows.findMany({
      orderBy: [{ column: "receivedAt", direction: "desc" }],
      limit: 1,
    });
    return row?.receivedAt;
  }

  protected async finish(
    row: GitHubDelivery,
    status: "handled" | "dropped",
    attempts: number,
    lastError?: string,
    projectId?: number,
  ): Promise<void> {
    await this.rows.updateById(row.id, {
      status,
      attempts,
      handledAt: this.dateTime.nowISOString(),
      // The body goes once the delivery is settled.
      payload: null as unknown as undefined,
      ...(lastError ? { lastError } : {}),
      ...(projectId !== undefined ? { projectId } : {}),
    });
  }

  protected parse(raw: string): Record<string, unknown> | undefined {
    try {
      return this.text.object(JSON.parse(raw));
    } catch {
      return undefined;
    }
  }
}
