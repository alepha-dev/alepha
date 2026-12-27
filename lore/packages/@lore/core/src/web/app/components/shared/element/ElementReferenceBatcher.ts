import { $hook, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";

import type { ElementReference } from "./wikiLinkResolver.ts";

/**
 * Coalesces concurrent per-`shortIds` reference lookups across mounted
 * `<LoreViewer>` instances (such as a Chat room or discussion thread) into
 * one batched request per `(kind, projectId)` and caches resolved references
 * per `shortId` (#Q5625).
 *
 * Without this, rendering 7+ messages citing distinct `#Q<n>` or `#F<n>`
 * references fires 7+ parallel `GET /api/projects/:projectId/{quests,folios}/refs`
 * requests within 2 seconds and trips `ui.repeated-action`.
 *
 * Lookups that come one after the other are grouped too: an answer revealed
 * word by word names its references one at a time (#Q6356). The first lookup
 * is sent at once, and the ones that follow wait for {@link SPACING_MS} to
 * have passed since it.
 *
 * The rows of a card ({@link loadRows}) go through the same batches (#Q6433):
 * they read the same endpoint as the links, so one limit counts both.
 *
 * Container-scoped (not module-global) so tests and SSR requests stay isolated.
 */
export class ElementReferenceBatcher {
  /**
   * Matches `useQuery`'s 5-minute stale window on element references.
   */
  public static readonly STALE_MS = 5 * 60_000;

  /**
   * Maximum distinct `shortIds` sent in one batched request (well under the
   * server's `MAX_REF_NUMBERS = 500`).
   */
  public static readonly MAX_BATCH_IDS = 200;

  /**
   * Least time between two batches of one bucket. At most five leave in the
   * 2 seconds `ui.repeated-action` counts over, one short of its limit of 6,
   * which leaves room for the picker's own list.
   */
  public static readonly SPACING_MS = 500;

  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * Per-bucket (`"<kind>:<projectId>"`) cache of resolved shortIds.
   * `null` records a confirmed miss so a broken `#Q999999` is not re-queried
   * on every render within `STALE_MS`.
   */
  protected readonly cache = new Map<
    string,
    Map<ReferenceId, { ref: unknown; expiresAt: number }>
  >();

  /**
   * Currently in-flight requests per bucket and shortId so a second viewer
   * mounting while a batch is already over the wire awaits the same fetch.
   */
  protected readonly inFlight = new Map<
    string,
    Map<ReferenceId, Promise<unknown>>
  >();

  /**
   * The batch being filled per bucket, sent by its timer.
   */
  protected readonly pending = new Map<string, PendingBatch>();

  /**
   * When the last batch of each bucket was sent.
   */
  protected readonly sentAt = new Map<string, number>();

  protected readonly onStop = $hook({
    on: "stop",
    handler: () => {
      for (const batch of this.pending.values()) {
        clearTimeout(batch.timer);
      }
      this.pending.clear();
    },
  });

  /**
   * Seed known references (e.g. from the picker query or workspace atom) into
   * the per-shortId cache so later viewers citing those IDs skip a network
   * round-trip.
   */
  public seed(bucketKey: string, refs: ReadonlyArray<ElementReference>): void {
    if (refs.length === 0) return;
    const expiresAt =
      this.dateTime.nowMillis() + ElementReferenceBatcher.STALE_MS;
    const store = this.bucketOf(this.cache, bucketKey);
    for (const ref of refs) {
      store.set(ref.number, { ref, expiresAt });
    }
  }

  /**
   * The references of `shortIds` already resolved, without asking for any.
   *
   * What a body still being written shows meanwhile: each reference it adds
   * makes its hook wait on a new list, and the titles that came back for the
   * previous one would otherwise wait with it.
   */
  public resolved(
    bucketKey: string,
    shortIds: ReadonlyArray<number>,
  ): ElementReference[] {
    const store = this.cache.get(bucketKey);
    if (!store) return [];
    const now = this.dateTime.nowMillis();
    const refs: ElementReference[] = [];
    for (const id of shortIds) {
      const hit = store.get(id);
      if (hit?.ref && hit.expiresAt > now) {
        refs.push(hit.ref as ElementReference);
      }
    }
    return refs;
  }

  /**
   * Resolve `shortIds` for `bucketKey`, serving fresh cached entries immediately,
   * joining any in-flight fetch for the same ID, and coalescing remaining
   * misses into one `fetcher(ids)` call: those of the current turn, or those
   * of the next {@link SPACING_MS} when a batch has just been sent.
   */
  public async load(
    bucketKey: string,
    shortIds: ReadonlyArray<number>,
    fetcher: (ids: number[]) => Promise<ElementReference[]>,
  ): Promise<ElementReference[]> {
    const unique = [
      ...new Set(shortIds.filter((n) => Number.isSafeInteger(n) && n > 0)),
    ];
    if (unique.length === 0) return [];

    const now = this.dateTime.nowMillis();
    const store = this.bucketOf(this.cache, bucketKey);
    const flight = this.bucketOf(this.inFlight, bucketKey);

    const resolved = new Map<number, ElementReference>();
    const awaitingFlight: Array<{
      id: number;
      promise: Promise<unknown>;
    }> = [];
    const toQueue: number[] = [];

    for (const id of unique) {
      const hit = store.get(id);
      if (hit && hit.expiresAt > now) {
        if (hit.ref) resolved.set(id, hit.ref as ElementReference);
        continue;
      }
      const existingFlight = flight.get(id);
      if (existingFlight) {
        awaitingFlight.push({ id, promise: existingFlight });
        continue;
      }
      toQueue.push(id);
    }

    const queuedPromise =
      toQueue.length > 0
        ? this.enqueue(bucketKey, toQueue, {
            fetcher,
            idOf: (ref) => (ref as ElementReference).number,
          })
        : undefined;

    const [settledFlight, fetchedQueued] = await Promise.all([
      awaitingFlight.length > 0
        ? Promise.all(
            awaitingFlight.map(async ({ id, promise }) => ({
              id,
              ref: await promise,
            })),
          )
        : undefined,
      queuedPromise,
    ]);

    if (settledFlight) {
      for (const { id, ref } of settledFlight) {
        if (ref) resolved.set(id, ref as ElementReference);
      }
    }

    if (fetchedQueued) {
      for (const ref of fetchedQueued as ElementReference[]) {
        resolved.set(ref.number, ref);
      }
    }

    return unique
      .map((id) => resolved.get(id))
      .filter((ref): ref is ElementReference => ref !== undefined);
  }

  /**
   * The rows of `ids`, read live: grouped with whatever else `bucketKey`
   * asks for, but never answered from the cache nor by a request already
   * sent, since a row shows a status and its caller decides how old that may
   * be (its `useQuery`'s `staleTime`, an invalidation).
   *
   * A first card is read at once; one that follows another request of its
   * bucket within {@link SPACING_MS} waits for what is left of it, which is
   * what keeps the page under the limit.
   *
   * Every caller of one bucket passes the same reader: one of them reads for
   * all. A row in a bucket {@link load} also reads must hold what a link reads
   * (`number`, `title`): one request then answers both.
   */
  public async loadRows<Row>(
    bucketKey: string,
    ids: ReadonlyArray<ReferenceId>,
    reader: ReferenceRowReader<Row>,
  ): Promise<Row[]> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return [];
    return (await this.enqueue(bucketKey, unique, {
      ...(reader as ReferenceRowReader<unknown>),
      rows: true,
    })) as Row[];
  }

  protected enqueue(
    bucketKey: string,
    ids: ReferenceId[],
    reader: BatchReader,
  ): Promise<unknown[]> {
    let batch = this.pending.get(bucketKey);
    if (!batch) {
      batch = {
        ids: new Set<ReferenceId>(),
        reader,
        waiters: [],
        timer: setTimeout(() => {
          void this.flush(bucketKey);
        }, this.waitOf(bucketKey)),
      };
      this.pending.set(bucketKey, batch);
    } else if (reader.rows || !batch.reader.rows) {
      // A row's read answers a link's too, never the other way round.
      batch.reader = reader;
    }

    for (const id of ids) {
      batch.ids.add(id);
    }

    return new Promise<unknown[]>((resolve, reject) => {
      batch.waiters.push({ ids, resolve, reject });
    });
  }

  /**
   * How long the next batch of `bucketKey` waits: not at all when none was
   * sent lately. Bounded, for a clock set back since the last one.
   */
  protected waitOf(bucketKey: string): number {
    const last = this.sentAt.get(bucketKey);
    if (last === undefined) return 0;
    const elapsed = Math.max(0, this.dateTime.nowMillis() - last);
    return Math.max(0, ElementReferenceBatcher.SPACING_MS - elapsed);
  }

  protected async flush(bucketKey: string): Promise<void> {
    const batch = this.pending.get(bucketKey);
    if (!batch) return;
    this.pending.delete(bucketKey);
    this.sentAt.set(bucketKey, this.dateTime.nowMillis());

    const allIds = [...batch.ids].sort((a, b) =>
      typeof a === "number" && typeof b === "number"
        ? a - b
        : String(a).localeCompare(String(b)),
    );
    const flight = this.bucketOf(this.inFlight, bucketKey);
    const store = this.bucketOf(this.cache, bucketKey);

    const batchPromise = this.fetchChunked(allIds, batch.reader);

    // Expose each ID as in-flight while the request runs so concurrent
    // viewers mounting mid-flight join the same request.
    const perId = new Map<ReferenceId, Promise<unknown>>();
    for (const id of allIds) {
      const p = batchPromise.then((map) => map.get(id) ?? null);
      p.catch(() => {});
      flight.set(id, p);
      perId.set(id, p);
    }

    try {
      const byId = await batchPromise;
      const expiresAt =
        this.dateTime.nowMillis() + ElementReferenceBatcher.STALE_MS;
      for (const id of allIds) {
        store.set(id, { ref: byId.get(id) ?? null, expiresAt });
      }
      for (const waiter of batch.waiters) {
        const result = waiter.ids
          .map((id) => byId.get(id))
          .filter((ref) => ref !== undefined);
        waiter.resolve(result);
      }
    } catch (error) {
      for (const waiter of batch.waiters) {
        waiter.reject(error);
      }
    } finally {
      for (const [id, p] of perId) {
        if (flight.get(id) === p) {
          flight.delete(id);
        }
      }
    }
  }

  protected async fetchChunked(
    ids: ReferenceId[],
    reader: BatchReader,
  ): Promise<Map<ReferenceId, unknown>> {
    const byId = new Map<ReferenceId, unknown>();
    const size = reader.maxIds ?? ElementReferenceBatcher.MAX_BATCH_IDS;
    for (let i = 0; i < ids.length; i += size) {
      for (const row of await reader.fetcher(ids.slice(i, i + size))) {
        byId.set(reader.idOf(row), row);
      }
    }
    return byId;
  }

  protected bucketOf<V>(
    map: Map<string, Map<ReferenceId, V>>,
    key: string,
  ): Map<ReferenceId, V> {
    let bucket = map.get(key);
    if (!bucket) {
      bucket = new Map<ReferenceId, V>();
      map.set(key, bucket);
    }
    return bucket;
  }
}

/**
 * A reference's number, or a job's id.
 */
export type ReferenceId = number | string;

/**
 * How the rows of one bucket are read.
 */
export interface ReferenceRowReader<Row> {
  // `any`: a bucket's ids are all numbers or all strings, and the caller
  // that names the bucket knows which.
  fetcher: (ids: any[]) => Promise<ReadonlyArray<Row>>;
  idOf: (row: Row) => ReferenceId;
  /**
   * Most ids one request takes, {@link ElementReferenceBatcher.MAX_BATCH_IDS}
   * by default.
   */
  maxIds?: number;
}

interface BatchReader extends ReferenceRowReader<unknown> {
  rows?: boolean;
}

interface PendingBatch {
  ids: Set<ReferenceId>;
  reader: BatchReader;
  waiters: Array<{
    ids: ReferenceId[];
    resolve: (rows: unknown[]) => void;
    reject: (error: unknown) => void;
  }>;
  timer: ReturnType<typeof setTimeout>;
}
