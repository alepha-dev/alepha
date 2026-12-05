import {
  $hook,
  $inject,
  AbortedError,
  Alepha,
  AlephaError,
  type Infer,
  SchemaValidator,
  type ZObject,
  z,
} from "alepha";
import { CryptoProvider } from "alepha/crypto";
import { DateTimeProvider } from "alepha/datetime";
import { LockProvider } from "alepha/lock";
import { $logger } from "alepha/logger";
import { $repository, DbConflictError, RepositoryProvider } from "alepha/orm";
import { BadRequestError, HttpError } from "alepha/server";
import { $topic, MemoryTopicProvider } from "alepha/topic";

import { type Parameter, parameters } from "../entities/parameters.ts";
import type { ParameterPrimitive } from "../primitives/$parameter.ts";
import type { ParameterStatus } from "../schemas/parameterStatusSchema.ts";
import type {
  ParameterOrigin,
  ParameterTreeNode,
} from "../schemas/parameterTreeNodeSchema.ts";

/**
 * Payload for parameter change events across instances.
 */
export interface ParameterChangePayload {
  name: string;
  instanceId: string;
}

/**
 * A parameter with a calculated status field.
 */
export type ParameterWithStatus = Parameter & { status: ParameterStatus };

/**
 * ParameterProvider manages versioned parameter persistence, caching,
 * migration, and synchronization.
 *
 * Features:
 * - Stores all parameter versions in the database
 * - Derives status from activationDate at query time (no stored status)
 * - Provides cross-instance notification via topic
 * - Supports schema migrations via hash comparison
 * - Manages per-parameter caching, loading, and subscriber notification
 */
export class ParameterProvider {
  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly dateTimeProvider = $inject(DateTimeProvider);
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly lockProvider = $inject(LockProvider);
  protected readonly schemaValidator = $inject(SchemaValidator);
  protected readonly repositoryProvider = $inject(RepositoryProvider);
  protected readonly repo = $repository(parameters);

  /**
   * Unique identifier for this instance (to avoid self-updates).
   */
  protected get instanceId(): string {
    this.cachedInstanceId ??= this.crypto.randomUUID();
    return this.cachedInstanceId;
  }

  protected cachedInstanceId: string | undefined;

  protected cacheKey(name: string): string {
    return name;
  }

  /**
   * In-memory cache of registered parameter primitives, keyed by name.
   */
  protected readonly primitives = new Map<string, ParameterPrimitive<any>>();

  /**
   * In-memory cached current content per parameter.
   */
  protected readonly cachedCurrent = new Map<string, unknown>();

  /**
   * In-memory cached next version info per parameter.
   */
  protected readonly cachedNext = new Map<
    string,
    { content: unknown; activationDate: string }
  >();

  /**
   * Set of parameter names that have completed initial load.
   */
  protected readonly loaded = new Set<string>();

  /**
   * Epoch millis of the last successful load (or local set) per cache key.
   * Drives the serverless revalidation TTL (see `revalidateAfterMs`).
   */
  protected readonly loadedAt = new Map<string, number>();

  /**
   * How long a cached value may serve before `get()` re-reads the DB.
   *
   * The in-memory caches are PER ISOLATE. On serverless runtimes
   * (Cloudflare Workers) many isolates serve the same app and the
   * cross-instance `syncTopic` is in memory, so a `set()` handled by one
   * isolate never reaches the others (and is not published there at all):
   * this TTL is what spreads it. Without one they would serve the stale
   * value until they are recycled.
   *
   * Defaults: 30 s on serverless, 0 (= never revalidate, the historical
   * behaviour) elsewhere. Override with the `PARAMETERS_CACHE_TTL_MS` env.
   */
  protected get revalidateAfterMs(): number {
    const raw = this.alepha.env.PARAMETERS_CACHE_TTL_MS as
      | string
      | number
      | undefined;
    if (raw !== undefined && raw !== "") return Number(raw);
    return this.alepha.isServerless() ? 30_000 : 0;
  }

  /**
   * Shared promises for deduplicating concurrent load() calls.
   */
  protected readonly loadPromises = new Map<string, Promise<void>>();

  /**
   * How long `get()` waits on a shared load before starting its own.
   *
   * ⚠️ On Cloudflare Workers a load's I/O belongs to the request that started
   * it. When that request is canceled (a client that disconnects mid-render)
   * its D1 query never settles, so the shared promise never settles either:
   * its `finally` never runs, it stays in {@link loadPromises}, and every
   * later `get()` on that isolate awaited it forever. On 2026-10-02 that hung
   * 20 to 40% of Lore's server-rendered pages, the ones reading realm
   * settings, with no exception and 2ms of CPU.
   *
   * Past this bound the waiter starts a load its own request owns. A healthy
   * load is milliseconds, so a slow one costs a duplicate query at worst.
   */
  protected readonly sharedLoadWaitMs: number = 3_000;

  /**
   * Generation counter per parameter, incremented on each doLoad call.
   * Used to discard results from superseded loads.
   */
  protected readonly loadGeneration = new Map<string, number>();

  /**
   * Subscriber callbacks per parameter name.
   */
  protected readonly subscribers = new Map<
    string,
    Array<(v: unknown) => void>
  >();

  /**
   * Set of parameter names that have already been checked for migration.
   */
  protected readonly migrationChecked = new Set<string>();

  /**
   * Computed schema hashes per parameter name.
   */
  protected readonly schemaHashes = new Map<string, Promise<string>>();

  /**
   * Pre-load all registered parameters on ready outside serverless runtimes.
   */
  protected readonly onReady = $hook({
    on: "ready",
    handler: async () => {
      if (this.alepha.isServerless()) {
        return;
      }
      for (const name of this.primitives.keys()) {
        await this.migrateWithLock(name);
      }
    },
  });

  /**
   * Topic for cross-instance change notification.
   * Payload is minimal, receivers call load() to fetch fresh data.
   */
  public readonly syncTopic = $topic({
    name: "parameter:sync",
    schema: {
      payload: z.object({
        name: z.text(),
        instanceId: z.text(),
      }),
    },
    handler: async ({ payload }) => {
      await this.handleChangeNotification(payload as ParameterChangePayload);
    },
  });

  // ---------------------------------------------------------------------------
  // Registration
  // ---------------------------------------------------------------------------

  /**
   * Register a parameter primitive with the provider.
   * Registration stays synchronous during primitive construction. Async
   * consumers await the same stored hashing promise before using its value.
   */
  public register(param: ParameterPrimitive<any>): void {
    this.primitives.set(param.name, param);
    this.schemaHashes.set(param.name, this.calculateSchemaHash(param.schema));
  }

  // ---------------------------------------------------------------------------
  // Public API used by $parameter primitive (thin delegates)
  // ---------------------------------------------------------------------------

  /**
   * Get the current parameter value asynchronously.
   * Lazy-loads from database on first call.
   * Checks if a cached next version has become current, and notifies
   * subscribers when that changes the value.
   */
  public async get(name: string): Promise<unknown> {
    const ck = this.cacheKey(name);
    if (!this.loaded.has(ck) || this.isStale(ck)) {
      await this.awaitSharedLoad(name, ck);
    }

    // Check if cached next has become current
    const cachedNext = this.cachedNext.get(ck);
    if (cachedNext) {
      const now = this.dateTimeProvider.now().toDate();
      if (new Date(cachedNext.activationDate) <= now) {
        const previous = this.getCachedCurrentContent(name);
        this.cachedCurrent.set(ck, cachedNext.content);
        this.cachedNext.delete(ck);
        this.reloadNextInBackground(name);
        // A later load finds the cache already switched, so this is the only
        // moment the change can be seen.
        if (JSON.stringify(previous) !== JSON.stringify(cachedNext.content)) {
          this.notifySubscribers(name);
        }
      }
    }

    const param = this.primitives.get(name);
    return this.cachedCurrent.has(ck)
      ? this.cachedCurrent.get(ck)
      : param?.options.default;
  }

  /**
   * Set a new parameter value.
   */
  public async set(
    name: string,
    value: unknown,
    options: SaveParameterOptions = {},
  ): Promise<void> {
    const schemaHash = (await this.schemaHashes.get(name)) ?? "";

    await this.save(name, value as Record<string, unknown>, schemaHash, {
      activationDate: options.activationDate,
      changeDescription: options.changeDescription,
      tags: options.tags,
      creatorId: options.creatorId,
      creatorName: options.creatorName,
    });
  }

  /**
   * Whether the cached value outlived the revalidation TTL.
   */
  protected isStale(ck: string): boolean {
    const ttl = this.revalidateAfterMs;
    if (ttl <= 0) return false;
    const at = this.loadedAt.get(ck);
    return at === undefined
      ? true
      : this.dateTimeProvider.nowMillis() - at > ttl;
  }

  /**
   * Subscribe to parameter changes.
   * Returns an unsubscribe function.
   */
  public sub(name: string, fn: (v: unknown) => void): () => void {
    const ck = this.cacheKey(name);
    if (!this.subscribers.has(ck)) {
      this.subscribers.set(ck, []);
    }
    this.subscribers.get(ck)!.push(fn);
    return () => {
      const subs = this.subscribers.get(ck);
      if (subs) {
        const idx = subs.indexOf(fn);
        if (idx >= 0) {
          subs.splice(idx, 1);
        }
      }
    };
  }

  /**
   * Load current and next values from database. Always starts a new load
   * (a `get()` joins the one in flight; this one must read again), which
   * supersedes any load still running.
   */
  public async load(name: string): Promise<void> {
    await this.startLoad(name, this.cacheKey(name));
  }

  /**
   * Start a load and share it under `ck` until it settles.
   */
  protected startLoad(name: string, ck: string): Promise<void> {
    // Clear in `finally`, not just on the success paths inside doLoad: a
    // rejected promise left in the map is re-awaited by every subsequent
    // get(), so one transient DB failure poisoned the parameter until the
    // process restarted. Only its OWN entry, though: a load that settles
    // after a newer one replaced it must not evict the newer one.
    const promise: Promise<void> = this.doLoad(name).finally(() => {
      if (this.loadPromises.get(ck) === promise) {
        this.loadPromises.delete(ck);
      }
    });
    this.loadPromises.set(ck, promise);
    return promise;
  }

  /**
   * Join the in-flight load for `ck`, or start one, without ever waiting on
   * a load that will not settle (see {@link sharedLoadWaitMs}).
   */
  protected async awaitSharedLoad(name: string, ck: string): Promise<void> {
    const shared = this.loadPromises.get(ck) ?? this.startLoad(name, ck);
    if (await this.settlesWithin(shared, this.sharedLoadWaitMs)) {
      // A load superseded by a newer one settles without having written
      // anything: the newer one holds the answer, so wait for that one.
      const newer = this.loadPromises.get(ck);
      if (newer && newer !== shared) {
        await this.awaitSharedLoad(name, ck);
      }
      return;
    }
    this.log.warn("Parameter load did not settle, starting a new one", {
      name,
      waitedMs: this.sharedLoadWaitMs,
    });
    await this.startLoad(name, ck);
  }

  /**
   * Whether `promise` settles within `ms`. A rejection propagates.
   */
  protected async settlesWithin(
    promise: Promise<void>,
    ms: number,
  ): Promise<boolean> {
    const timer = new AbortController();
    try {
      return await Promise.race([
        promise.then(() => true),
        this.dateTimeProvider
          .wait(ms, { signal: timer.signal })
          .then(() => false),
      ]);
    } finally {
      timer.abort(new AbortedError("Wait settled"));
    }
  }

  /**
   * Get the cached current content, falling back to default.
   * Synchronous access for admin API.
   */
  public getCachedCurrentContent(name: string): unknown {
    const ck = this.cacheKey(name);
    if (this.cachedCurrent.has(ck)) {
      return this.cachedCurrent.get(ck);
    }
    const param = this.primitives.get(name);
    return param?.options.default;
  }

  /**
   * Whether the parameter is using its default value (no DB value loaded).
   */
  public isUsingDefault(name: string): boolean {
    return !this.cachedCurrent.has(this.cacheKey(name));
  }

  // ---------------------------------------------------------------------------
  // Database operations
  // ---------------------------------------------------------------------------

  /**
   * Load the current and next parameter values from database.
   * Current: latest version with activationDate <= now.
   * Next: earliest version with activationDate > now.
   */
  public async loadCurrentAndNext(
    name: string,
  ): Promise<{ current: Parameter | null; next: Parameter | null; now: Date }> {
    const now = this.dateTimeProvider.now().toDate();
    const nowIso = now.toISOString();

    const [currentRows, nextRows] = await Promise.all([
      this.repo.findMany({
        where: { name, activationDate: { lte: nowIso } },
        orderBy: { column: "activationDate", direction: "desc" },
        limit: 2,
      }),
      this.repo.findMany({
        where: { name, activationDate: { gt: nowIso } },
        orderBy: { column: "activationDate", direction: "asc" },
        limit: 1,
      }),
    ]);

    // Secondary sort by version descending for same-millisecond ties
    const current =
      currentRows.length > 1 &&
      new Date(currentRows[0].activationDate).getTime() ===
        new Date(currentRows[1].activationDate).getTime()
        ? [...currentRows].sort((a, b) => b.version - a.version)[0]
        : (currentRows[0] ?? null);

    return {
      current: current ?? null,
      next: nextRows[0] ?? null,
      now,
    };
  }

  /**
   * Calculate statuses for a list of parameter versions.
   * Derives status from activationDate relative to now:
   * - The latest version with activationDate <= now is "current"
   * - The earliest version with activationDate > now is "next"
   * - Other future versions are "future"
   * - Other past versions are "expired"
   */
  public calculateStatuses<T extends Parameter>(
    versions: T[],
    now?: Date,
  ): Array<T & { status: ParameterStatus }> {
    const effectiveNow = now ?? this.dateTimeProvider.now().toDate();

    // Sort by activationDate ascending, then version ascending for ties
    const sorted = [...versions].sort((a, b) => {
      const timeDiff =
        new Date(a.activationDate).getTime() -
        new Date(b.activationDate).getTime();
      if (timeDiff !== 0) return timeDiff;
      return a.version - b.version;
    });

    // Find which should be current (latest activated)
    const pastVersions = sorted.filter(
      (v) => new Date(v.activationDate) <= effectiveNow,
    );
    const nextVersionCandidate = sorted.find(
      (v) => new Date(v.activationDate) > effectiveNow,
    );

    const currentVersion = pastVersions[pastVersions.length - 1];
    const nextVersion = nextVersionCandidate;

    return sorted.map((v) => {
      let status: ParameterStatus;
      if (currentVersion && v.id === currentVersion.id) {
        status = "current";
      } else if (nextVersion && v.id === nextVersion.id) {
        status = "next";
      } else if (new Date(v.activationDate) > effectiveNow) {
        status = "future";
      } else {
        status = "expired";
      }
      return { ...v, status };
    });
  }

  /**
   * The statuses of `versions` among ALL the versions of `name`, in the order
   * {@link calculateStatuses} returns them.
   *
   * `calculateStatuses` only knows the rows it is handed, so on one version
   * or one page of the history it calls "current" whatever is latest in
   * that slice. Here the current and the next version are read from the
   * database first.
   */
  public async calculateStatusesOf<T extends Parameter>(
    name: string,
    versions: T[],
  ): Promise<Array<T & { status: ParameterStatus }>> {
    const { current, next, now } = await this.loadCurrentAndNext(name);
    return this.calculateStatuses(versions, now).map((version) => {
      let status: ParameterStatus;
      if (current && version.id === current.id) {
        status = "current";
      } else if (next && version.id === next.id) {
        status = "next";
      } else if (new Date(version.activationDate) > now) {
        status = "future";
      } else {
        status = "expired";
      }
      return { ...version, status };
    });
  }

  /**
   * Save a new parameter version.
   *
   * @param name - Parameter name (e.g., "app.features.flags")
   * @param content - New parameter content
   * @param schemaHash - Hash of the schema for migration detection
   * @param options - Additional options (activation date, creator info, etc.)
   */
  public async save<T extends ZObject>(
    name: string,
    content: Infer<T>,
    schemaHash: string,
    options: SaveParameterOptions = {},
  ): Promise<ParameterWithStatus> {
    // Resolve empty schema hash from registered primitive
    if (!schemaHash) {
      schemaHash = (await this.schemaHashes.get(name)) ?? "";
    }

    // Validate content against the registered schema when the schema hash
    // matches. A mismatched hash means the content is from a different
    // schema version (e.g., migration seed) and should not be validated
    // against the current schema.
    const param = this.primitives.get(name);
    if (param && schemaHash === (await this.schemaHashes.get(name))) {
      content = this.alepha.codec.validate(param.schema, content) as Infer<T>;
      // The parameter's own rules, past what a schema can say (a setting
      // that needs another one). A refusal is the caller's to fix, so it
      // answers 400 with its message, as a schema error does. Skipped for
      // the seed and the migration, which write what is already in force.
      if (param.options.validate && options.validate !== false) {
        try {
          param.options.validate(content);
        } catch (error) {
          if (error instanceof HttpError) throw error;
          throw new BadRequestError(
            error instanceof Error ? error.message : String(error),
          );
        }
      }
    }

    const now = this.dateTimeProvider.now().toDate();
    const activationDate = options.activationDate ?? now;
    const isImmediate = activationDate <= now;

    // Get all versions to determine next version number and previous content
    const versions = await this.repo.findMany({
      where: { name },
      orderBy: { column: "version", direction: "desc" },
    });

    const latestVersion = versions[0];
    if (
      options.expectedVersion !== undefined &&
      options.expectedVersion > (latestVersion?.version ?? 0)
    ) {
      // A version from the future: nothing a writer read. A smaller one needs
      // no check here, since the insert below collides on the unique index,
      // which is also what catches two writers that read the same version.
      throw new DbConflictError(
        `Parameter '${name}' is at version ${latestVersion?.version ?? 0}, not ${options.expectedVersion}`,
      );
    }
    const newVersion =
      options.expectedVersion !== undefined
        ? options.expectedVersion + 1
        : (latestVersion?.version ?? 0) + 1;

    // The content this save replaces is the current version's: the latest
    // `activationDate` at or before now, which a back-dated save makes
    // different from the highest version number.
    const currentVersion = this.calculateStatuses(versions, now).find(
      (v) => v.status === "current",
    );
    const previousContent = currentVersion?.content;

    // Check for schema migration
    let migrationLog: string | undefined;
    if (latestVersion && latestVersion.schemaHash !== schemaHash) {
      migrationLog = `Schema changed from ${latestVersion.schemaHash} to ${schemaHash} at version ${newVersion}`;
      this.log.info("Parameter schema migration detected", {
        name,
        migrationLog,
      });
    }

    // Insert new version
    const inserted = await this.repo.create({
      name,
      content: content as Record<string, unknown>,
      schemaHash,
      activationDate: activationDate.toISOString(),
      version: newVersion,
      changeDescription: options.changeDescription,
      tags: options.tags,
      creatorId: options.creatorId,
      creatorName: options.creatorName,
      previousContent: previousContent as Record<string, unknown> | undefined,
      migrationLog,
    });

    // Calculate status from existing versions + the newly inserted row
    const withStatuses = this.calculateStatuses([...versions, inserted]);
    const insertedWithStatus = withStatuses.find((v) => v.id === inserted.id)!;

    // Every writer, including the admin API, updates its own cache before
    // publishing: this instance ignores its own change notifications.
    // An expired version must not displace the actual current value.
    const ck = this.cacheKey(name);
    // A load that read the database before this insert must not settle on
    // top of it: moving the generation makes it discard what it read. That
    // load may as well have read a write newer than this one, so when one
    // was in flight a fresh load runs below and the cache ends on the
    // database's answer.
    const loadInFlight = this.loadPromises.has(ck);
    this.loadGeneration.set(ck, (this.loadGeneration.get(ck) ?? 0) + 1);
    const current = withStatuses.find(
      (version) => version.status === "current",
    );
    const next = withStatuses.find((version) => version.status === "next");
    const previous = this.cachedCurrent.get(ck);
    if (current) {
      this.cachedCurrent.set(ck, current.content);
    }
    if (next) {
      this.cachedNext.set(ck, {
        content: next.content,
        activationDate: next.activationDate,
      });
    } else {
      this.cachedNext.delete(ck);
    }
    this.loadedAt.set(ck, this.dateTimeProvider.nowMillis());
    if (
      current &&
      JSON.stringify(previous) !== JSON.stringify(current.content)
    ) {
      this.notifySubscribers(name);
    }

    if (loadInFlight) {
      try {
        await this.startLoad(name, ck);
      } catch (error) {
        this.log.warn("Failed to reload a parameter after a save", {
          name,
          error,
        });
      }
    }

    if (isImmediate) {
      await this.publishChange(name);
    } else {
      // A scheduled version is published too: the other instances reload
      // and hold it as their next, which is what lets each switch on its
      // own `get()` at the activation date. Nothing changes value yet, so a
      // publish that fails is not worth failing a row already written.
      try {
        await this.publishChange(name);
      } catch (error) {
        this.log.warn(
          "Scheduled parameter saved, but its change was not published: other instances hold it once they next reload",
          { name, error },
        );
      }
    }

    this.log.info("Parameter saved", {
      name,
      version: newVersion,
      status: insertedWithStatus.status,
    });

    return insertedWithStatus;
  }

  /**
   * Best-effort left join embedding the creating user on each version, so the
   * admin UI can render a human-readable identifier (live, not snapshotted)
   * instead of the bare `creatorId`. Joins `parameters.creatorId` → `users.id`.
   *
   * The `users` entity is resolved from the repository registry at runtime
   * rather than imported: that keeps the parameters module free of any
   * dependency on the users module (no import, no circular-import risk). When
   * the users module is not registered the join is skipped and `creator` comes
   * back undefined.
   */
  protected resolveCreatorJoin() {
    const usersEntity = this.repositoryProvider
      .getRepositories()
      .find((repo) => repo.entity.name === "users")?.entity;
    if (!usersEntity) {
      return undefined;
    }
    return {
      creator: {
        join: usersEntity,
        on: ["creatorId", usersEntity.cols.id] as [
          "creatorId",
          { name: string },
        ],
      },
    };
  }

  /**
   * The latest version number of a parameter, scheduled ones included, or 0
   * when it was never saved: what a writer passes back as `expectedVersion`.
   */
  public async getLatestVersion(name: string): Promise<number> {
    const [latest] = await this.repo.findMany({
      where: { name },
      orderBy: { column: "version", direction: "desc" },
      limit: 1,
    });
    return latest?.version ?? 0;
  }

  /**
   * Get all versions of a parameter, each with the creating user embedded
   * (best-effort, see {@link resolveCreatorJoin}).
   */
  public async getHistory(
    name: string,
    options?: { limit?: number; offset?: number },
  ): Promise<Parameter[]> {
    const withCreator = this.resolveCreatorJoin();
    return this.repo.findMany({
      where: { name },
      orderBy: { column: "version", direction: "desc" },
      limit: options?.limit,
      offset: options?.offset,
      ...(withCreator ? { with: withCreator } : {}),
    });
  }

  /**
   * Delete all versions of a parameter.
   */
  public async delete(name: string): Promise<void> {
    await this.repo.deleteMany({ name: { eq: name } });
    this.evictCaches(name);
    // Evicting locally is not enough: other instances keep serving the
    // deleted value indefinitely (the Node default TTL is 0, so nothing
    // revalidates). `save()` already publishes, deletes must too.
    await this.publishChange(name);
    this.log.info("Parameter deleted", { name });
  }

  /**
   * Delete all versions of many parameters by name in one repository call.
   */
  public async deleteMany(names: string[]): Promise<string[]> {
    if (names.length === 0) return [];
    await this.repo.deleteMany({ name: { inArray: names } });
    // Every local cache first: a publish that fails must not leave the
    // names after it serving rows that are gone.
    for (const name of names) {
      this.evictCaches(name);
    }
    for (const name of names) {
      await this.publishChange(name);
    }
    this.log.info("Parameters deleted", { count: names.length });
    return names;
  }

  /**
   * Drop every cache entry of `name`.
   */
  protected evictCaches(name: string): void {
    const ck = this.cacheKey(name);
    this.cachedCurrent.delete(ck);
    this.cachedNext.delete(ck);
    this.loaded.delete(ck);
    this.loadPromises.delete(ck);
    this.loadGeneration.delete(ck);
    this.migrationChecked.delete(ck);
  }

  /**
   * Get a specific version of a parameter.
   */
  public async getVersion(
    name: string,
    version: number,
  ): Promise<Parameter | null> {
    const versions = await this.repo.findMany({
      where: { name, version },
    });
    return versions[0] ?? null;
  }

  /**
   * Get the version that was IN FORCE at `at`, the latest one whose
   * `activationDate` is at or before that instant.
   *
   * `get()` and {@link loadCurrentAndNext} are now-relative, which is wrong
   * for domains that price or decide against the time of an EVENT rather than
   * the time of the read: an event captured offline and uploaded hours later
   * must be evaluated with the parameters that were live when it happened,
   * not with whatever is live at ingest. Returns `null` when `at` predates
   * the first version.
   *
   * Deliberately NOT cached: the caller supplies an arbitrary instant, so the
   * per-name value caches (which model "now") do not apply. Reads hit the
   * `(name, activationDate)` index.
   */
  public async getVersionAt(
    name: string,
    at: string | Date,
  ): Promise<Parameter | null> {
    const instant = (at instanceof Date ? at : new Date(at)).toISOString();
    const rows = await this.repo.findMany({
      where: { name, activationDate: { lte: instant } },
      orderBy: { column: "activationDate", direction: "desc" },
      limit: 2,
    });

    // Same-millisecond tie-break as loadCurrentAndNext: the highest version
    // wins, so two versions scheduled on the same instant resolve stably.
    if (
      rows.length > 1 &&
      new Date(rows[0].activationDate).getTime() ===
        new Date(rows[1].activationDate).getTime()
    ) {
      return [...rows].sort((a, b) => b.version - a.version)[0];
    }
    return rows[0] ?? null;
  }

  /**
   * Rollback to a previous version by creating a new version with old content.
   */
  public async rollback(
    name: string,
    targetVersion: number,
    options: SaveParameterOptions = {},
  ): Promise<ParameterWithStatus> {
    const target = await this.getVersion(name, targetVersion);

    if (!target) {
      throw new AlephaError(
        `Parameter version not found: ${name}@${targetVersion}`,
      );
    }

    return this.save(
      name,
      target.content as Infer<ZObject>,
      target.schemaHash,
      {
        ...options,
        changeDescription:
          options.changeDescription ?? `Rollback to version ${targetVersion}`,
      },
    );
  }

  /**
   * Get current parameter value with fallback to default from registered primitive.
   * Returns the in-memory current value which may be the default if never saved.
   */
  public getCurrentValue(
    name: string,
  ): { content: unknown; isDefault: boolean } | null {
    if (!this.primitives.has(name)) {
      return null;
    }
    return {
      content: this.getCachedCurrentContent(name),
      isDefault: this.isUsingDefault(name),
    };
  }

  /**
   * Get parameter info including current value with default fallback.
   *
   * When no version exists in the DB yet but a primitive is registered, this
   * lazily materializes v1 from the primitive's `default`. After this call,
   * the parameter has a concrete current row admins can edit / roll back /
   * compare against, instead of running on phantom defaults-from-code state.
   * Idempotent: subsequent calls return the same row without re-creating.
   */
  public async getCurrentWithDefault(name: string): Promise<{
    current: ParameterWithStatus | null;
    next: ParameterWithStatus | null;
    defaultValue: unknown;
    currentValue: unknown;
    schema: Record<string, unknown> | null;
    description: string | null;
  }> {
    let { current, next } = await this.loadCurrentAndNext(name);

    // Get default and current from registered primitive
    const param = this.primitives.get(name);

    // No version in DB yet but the primitive is registered: seed v1 from
    // the compiled defaults. Always-on parameters are then a tangible row
    // the admin UI can edit (and that history can grow from). Unregistered
    // names (orphans from a removed `$parameter`) are not seeded.
    if (!current && param) {
      try {
        current = await this.save(
          name,
          param.options.default as Infer<ZObject>,
          (await this.schemaHashes.get(name)) ?? "",
          {
            changeDescription: "Auto-seeded from compiled defaults",
            validate: false,
          },
        );
      } catch (err) {
        // A concurrent caller may have raced us to insert v1; fall back to
        // re-reading instead of bubbling up a unique-constraint error.
        this.log.warn("Auto-seed of parameter failed, retrying read", {
          name,
          error: (err as Error).message,
        });
        ({ current, next } = await this.loadCurrentAndNext(name));
      }
    }

    const defaultValue = param?.options.default ?? null;
    const currentValue = this.getCachedCurrentContent(name) ?? null;
    // Serialize the Zod schema to JSON Schema for transport. `param.schema` is a
    // live `ZodObject` instance, not a plain record, so it fails the response's
    // `z.json()` validation ("expected record, received ZodObject") and the
    // admin UI (which round-trips via `jsonSchemaToZod`) can't rebuild a form
    // from it.
    const schema = param?.schema ? z.toJSONSchema(param.schema) : null;

    return {
      current: current ? { ...current, status: "current" as const } : null,
      next: next ? { ...next, status: "next" as const } : null,
      defaultValue,
      currentValue,
      schema,
      description: param?.options.description ?? null,
    };
  }

  /**
   * Get all unique parameter names (for tree view).
   */
  public async getParameterNames(): Promise<string[]> {
    const results = await this.repo.findMany({
      columns: ["name"],
      distinct: ["name"],
      orderBy: { column: "name", direction: "asc" },
    });

    return results.map((r) => r.name);
  }

  /**
   * Build a tree structure from parameter names for UI.
   *
   * Includes both database parameters and registered (but not yet saved)
   * parameters, and says which is which on every node: a name in the
   * database with no `$parameter` behind it is an orphan (a rename or a
   * removal leaves one, and so does a module not loaded in this process),
   * a name registered but never saved is the opposite and is the reason
   * the union exists. The two used to be indistinguishable here, while the
   * seeding path already skipped orphans on purpose.
   */
  public async getParameterTree(): Promise<ParameterTreeNode[]> {
    const dbNames = new Set(await this.getParameterNames());
    const registeredNames = new Set(this.primitives.keys());
    const allNames = [...new Set([...dbNames, ...registeredNames])].sort();
    return this.buildTree(allNames, (name) =>
      dbNames.has(name) && registeredNames.has(name)
        ? "both"
        : registeredNames.has(name)
          ? "registered"
          : "orphan",
    );
  }

  // ---------------------------------------------------------------------------
  // Internal: loading, migration, notification
  // ---------------------------------------------------------------------------

  /**
   * Internal load implementation.
   * Fetches current and next from database, updates cache.
   */
  protected async doLoad(name: string): Promise<void> {
    const ck = this.cacheKey(name);
    const gen = (this.loadGeneration.get(ck) ?? 0) + 1;
    this.loadGeneration.set(ck, gen);

    const { current, next } = await this.loadCurrentAndNext(name);
    const schemaHash = (await this.schemaHashes.get(name)) ?? "";

    // Superseded by a newer load, discard results
    if (this.loadGeneration.get(ck) !== gen) return;

    // Check if migration is needed
    if (current && !this.migrationChecked.has(ck)) {
      this.migrationChecked.add(ck);
      const migration = await this.migrateValue(
        name,
        current.content,
        current.schemaHash,
      );
      if (migration) {
        this.log.info("Auto-migrating parameter", {
          name,
          description: migration.description,
        });
        // The unique (name, version) index is the claim: two instances that
        // migrate at once both compute the same next version, the first
        // insert wins, and the other gets a conflict. That holds where the
        // migration lock cannot, on workerd, whose lock is per isolate and
        // which never takes it (#Q3184). The loser reads the winner's row.
        let migratedHere = true;
        try {
          await this.save(
            name,
            migration.value as Record<string, unknown>,
            schemaHash,
            {
              changeDescription: migration.description,
              validate: false,
            },
          );
        } catch (e) {
          if (!(e instanceof DbConflictError)) throw e;
          migratedHere = false;
          this.log.debug("Parameter migrated by another instance", { name });
        }
        // Reload after migration to get the new current
        const updated = await this.loadCurrentAndNext(name);
        if (updated.current) {
          this.cachedCurrent.set(ck, updated.current.content);
        } else {
          this.cachedCurrent.delete(ck);
        }
        if (updated.next) {
          this.cachedNext.set(ck, {
            content: updated.next.content,
            activationDate: updated.next.activationDate,
          });
        } else {
          this.cachedNext.delete(ck);
        }
        this.loaded.add(ck);
        this.loadedAt.set(ck, this.dateTimeProvider.nowMillis());
        this.loadPromises.delete(ck);
        // save() already notified subscribers of the migrated value; when the
        // other instance's save won, this one has to.
        if (!migratedHere) this.notifySubscribers(name);
        return;
      }
    }

    const prev = this.cachedCurrent.get(ck);
    const hadPrev = this.cachedCurrent.has(ck);
    if (current) {
      this.cachedCurrent.set(ck, current.content);
    } else {
      this.cachedCurrent.delete(ck);
    }
    if (next) {
      this.cachedNext.set(ck, {
        content: next.content,
        activationDate: next.activationDate,
      });
    } else {
      this.cachedNext.delete(ck);
    }
    this.loaded.add(ck);
    this.loadedAt.set(ck, this.dateTimeProvider.nowMillis());
    this.loadPromises.delete(ck);

    if (
      hadPrev &&
      JSON.stringify(prev) !== JSON.stringify(this.cachedCurrent.get(ck))
    ) {
      this.notifySubscribers(name);
    }
  }

  /**
   * Run the boot migration under the lock provider (Node.js only). With a
   * shared `LockProvider` the instances booting together take turns; with
   * the default in-memory one the lock is per process. Either way the unique
   * `(name, version)` index is what refuses a second migration computed from
   * the same row (see {@link doLoad}).
   */
  protected async migrateWithLock(name: string): Promise<void> {
    const lockKey = `parameter:migrate:${name}`;
    const lockId = this.crypto.randomUUID();

    const value = await this.lockProvider.set(lockKey, lockId, true, 30_000);

    if (value === lockId) {
      // We got the lock, run migration
      try {
        await this.doLoad(name);
      } finally {
        await this.lockProvider.del(lockKey);
      }
    } else {
      // Another instance holds the lock, wait then load
      await this.waitForLock(lockKey);
      await this.doLoad(name);
    }
  }

  /**
   * Poll until a lock is released (or TTL expires).
   * Uses a probe-only SET NX with minimal TTL to detect release
   * without holding the lock longer than necessary.
   */
  protected async waitForLock(lockKey: string): Promise<void> {
    const maxWait = 30_000;
    const probeId = this.crypto.randomUUID();
    const start = this.dateTimeProvider.nowMillis();
    while (this.dateTimeProvider.nowMillis() - start < maxWait) {
      await this.dateTimeProvider.wait(500);
      const value = await this.lockProvider.set(lockKey, probeId, true, 500);
      if (value === probeId) {
        await this.lockProvider.del(lockKey);
        return;
      }
    }
  }

  /**
   * Attempt to migrate a DB value to the current schema.
   * Returns the migrated value if successful, or null if no migration needed.
   *
   * Cascade:
   * 1. Run user migrate() if provided
   * 2. Validate result against schema
   * 3. If invalid, shallow merge DB value with defaults
   * 4. Validate merged result
   * 5. If still invalid, use defaults
   */
  protected async migrateValue(
    name: string,
    dbValue: unknown,
    dbSchemaHash: string,
  ): Promise<{ value: unknown; description: string } | null> {
    const schemaHash = (await this.schemaHashes.get(name)) ?? "";
    const param = this.primitives.get(name);
    if (!param) {
      return null;
    }

    // No migration if schema hash matches
    if (dbSchemaHash === schemaHash) {
      return null;
    }

    const schema = param.schema;
    const defaults = param.options.default;

    // Step 1: Try user-provided migrate function
    if (param.options.migrate) {
      try {
        const migrated = param.options.migrate(dbValue);
        if (this.isValid(schema, migrated)) {
          if (JSON.stringify(migrated) === JSON.stringify(dbValue)) {
            return null;
          }
          return {
            value: migrated,
            description: "Auto-migrated: user migration function",
          };
        }
        this.log.warn(
          "Parameter migrate() returned invalid value, falling through to merge",
          { name },
        );
      } catch (err) {
        this.log.warn("Parameter migrate() threw, falling through to merge", {
          name,
          error: err,
        });
      }
    }

    // Step 2: Strip unknown keys and check if DB value is valid for new schema
    const schemaKeys = new Set(Object.keys(z.schema.shape(schema)));
    const stripped = this.pickSchemaKeys(
      dbValue as Record<string, unknown>,
      schemaKeys,
    );

    if (this.isValid(schema, stripped)) {
      if (JSON.stringify(stripped) === JSON.stringify(dbValue)) {
        return null;
      }
      return {
        value: stripped,
        description: "Auto-migrated: stripped unknown fields",
      };
    }

    // Step 3: Shallow merge DB value with defaults, keeping only schema keys
    const merged = this.pickSchemaKeys(
      Object.assign(
        {},
        defaults as Record<string, unknown>,
        dbValue as Record<string, unknown>,
      ),
      schemaKeys,
    );

    if (this.isValid(schema, merged)) {
      return {
        value: merged,
        description: "Auto-migrated: merged with defaults",
      };
    }

    // Step 4: Full reset to defaults
    return {
      value: defaults,
      description: "Auto-migrated: reset to defaults (schema incompatible)",
    };
  }

  /**
   * Reload next version info in background (non-blocking).
   */
  protected reloadNextInBackground(name: string): void {
    const ck = this.cacheKey(name);
    this.loadCurrentAndNext(name)
      .then(({ next }) => {
        if (next) {
          this.cachedNext.set(ck, {
            content: next.content,
            activationDate: next.activationDate,
          });
        } else {
          this.cachedNext.delete(ck);
        }
      })
      .catch((err) => {
        this.log.warn("Failed to reload next parameter version", {
          name,
          error: err,
        });
      });
  }

  /**
   * Notify all subscribers of a value change.
   */
  protected notifySubscribers(name: string): void {
    const ck = this.cacheKey(name);
    const subs = this.subscribers.get(ck);
    if (!subs) return;
    const param = this.primitives.get(name);
    const value = this.cachedCurrent.has(ck)
      ? this.cachedCurrent.get(ck)
      : param?.options.default;
    for (const fn of subs) {
      fn(value);
    }
  }

  /**
   * Probe whether a value matches the schema, without throwing or mutating.
   */
  protected isValid(schema: ZObject, value: unknown): boolean {
    try {
      this.schemaValidator.validate(schema, value);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Return a new object containing only keys present in the schema.
   */
  protected pickSchemaKeys(
    obj: Record<string, unknown>,
    schemaKeys: Set<string>,
  ): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    for (const key of schemaKeys) {
      if (key in obj) {
        result[key] = obj[key];
      }
    }
    return result;
  }

  /**
   * Calculate a hash of the schema for migration detection.
   * Uses CryptoProvider for proper SHA-256 hashing.
   */
  protected calculateSchemaHash(schema: ZObject): Promise<string> {
    return this.crypto.hash(JSON.stringify(schema));
  }

  /**
   * Publish change notification to other instances.
   */
  protected async publishChange(name: string): Promise<void> {
    // On Workers the topic is in memory, so it reaches no other isolate:
    // there the revalidation TTL (`revalidateAfterMs`) is what spreads a
    // change, and publishing would only pretend to (#Q3184).
    if (
      this.alepha.isServerless() &&
      this.syncTopic.provider instanceof MemoryTopicProvider
    ) {
      return;
    }
    await this.syncTopic.publish({
      name,
      instanceId: this.instanceId,
    });
  }

  /**
   * Handle incoming change notification from other instances.
   * Reloads the parameter from DB.
   */
  protected async handleChangeNotification(
    payload: ParameterChangePayload,
  ): Promise<void> {
    // Ignore messages from self
    if (payload.instanceId === this.instanceId) {
      return;
    }

    if (!this.primitives.has(payload.name)) {
      return;
    }

    await this.load(payload.name);
  }

  /**
   * Build tree structure from dot-notation names.
   *
   * `originOf` names each leaf's origin; a folder takes the origin its
   * descendants agree on, `both` when they do not. Absent, every node is
   * `both`, which is what a caller with one source means.
   */
  protected buildTree(
    names: string[],
    originOf: (name: string) => ParameterOrigin = () => "both",
  ): ParameterTreeNode[] {
    const root: ParameterTreeNode[] = [];

    for (const name of names) {
      const parts = name.split(".");
      let currentLevel = root;

      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        const isLeaf = i === parts.length - 1;
        const path = parts.slice(0, i + 1).join(".");

        let existing = currentLevel.find((n) => n.name === part);

        if (!existing) {
          existing = {
            name: part,
            path,
            isLeaf,
            origin: "both",
            children: [],
          };
          currentLevel.push(existing);
        }

        if (isLeaf) {
          existing.isLeaf = true;
          existing.origin = originOf(name);
        }

        currentLevel = existing.children;
      }
    }

    this.settleFolderOrigins(root);
    return root;
  }

  /**
   * A folder's origin is what its leaves agree on. Computed after the walk,
   * because a folder is created by its first leaf and only knows the rest
   * once they are all in.
   */
  protected settleFolderOrigins(nodes: ParameterTreeNode[]): void {
    for (const node of nodes) {
      if (node.children.length === 0) {
        continue;
      }
      this.settleFolderOrigins(node.children);
      const origins = new Set<ParameterOrigin>(
        node.children.map((child: ParameterTreeNode) => child.origin),
      );
      // A folder that is also a leaf counts its own row too.
      if (node.isLeaf) {
        origins.add(node.origin);
      }
      node.origin = origins.size === 1 ? [...origins][0]! : "both";
    }
  }
}

export interface SaveParameterOptions {
  activationDate?: Date;
  changeDescription?: string;
  tags?: string[];
  creatorId?: string;
  creatorName?: string;
  /**
   * The version the caller's edit started from (0 for a parameter never
   * saved). The new row is inserted as `expectedVersion + 1`, so when another
   * writer saved in between, the unique `(name, version)` index refuses it and
   * `save` throws `DbConflictError` instead of silently writing over their
   * change. Omitted, the new row takes the latest version + 1, as always.
   */
  expectedVersion?: number;
  /**
   * Whether the parameter's `validate` option runs on this save. `false`
   * for the writes that only record what is already in force: the seed from
   * the compiled default and an automatic migration.
   *
   * @default true
   */
  validate?: boolean;
}
