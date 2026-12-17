import { createHash, randomBytes } from "node:crypto";

import { $inject, Alepha } from "alepha";
import { BackgroundTaskProvider } from "alepha/background";
import { $cache } from "alepha/cache";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import {
  $repository,
  DbEntityNotFoundError,
  type Page,
  type PgQueryWhere,
  RepositoryProvider,
  sql,
} from "alepha/orm";
import {
  type IssuerResolver,
  SecurityProvider,
  type UserAccount,
  type UserInfo,
  withAuthorizedContext,
} from "alepha/security";
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  type ServerRequest,
} from "alepha/server";

import { ApiKeyAudits } from "../audits/ApiKeyAudits.ts";
import { type ApiKeyEntity, apiKeyEntity } from "../entities/apiKeyEntity.ts";
import { ApiKeyNotifications } from "../notifications/ApiKeyNotifications.ts";
import { ApiKeyParameters } from "../parameters/ApiKeyParameters.ts";
import type { AdminApiKeyResource } from "../schemas/adminApiKeyResourceSchema.ts";
import {
  type ApiKeyExpiresIn,
  apiKeyExpiresInSchema,
} from "../schemas/apiKeyExpiresInSchema.ts";
import type { ApiKeyOptionsResponse } from "../schemas/apiKeyOptionsResponseSchema.ts";
import type { ApiKeyStatus } from "../schemas/apiKeyStatusSchema.ts";
import { ApiKeyIpAllowlist } from "./ApiKeyIpAllowlist.ts";

export class ApiKeyService {
  protected readonly alepha = $inject(Alepha);
  protected readonly audits = $inject(ApiKeyAudits);
  protected readonly background = $inject(BackgroundTaskProvider);
  protected readonly dateTimeProvider = $inject(DateTimeProvider);
  protected readonly ipAllowlist = $inject(ApiKeyIpAllowlist);
  protected readonly log = $logger();
  protected readonly parameters = $inject(ApiKeyParameters);
  protected readonly repo = $repository(apiKeyEntity);
  protected readonly repositoryProvider = $inject(RepositoryProvider);
  protected readonly securityProvider = $inject(SecurityProvider);

  /**
   * Remember a validated key's row for 30 seconds, in this process.
   *
   * The ttl is the revocation delay: revoking or rotating a key evicts the
   * row in the process that did it, and no other process hears of it. An
   * instance or isolate that validated the token before keeps its own copy
   * until the entry ends, so a revoked or rotated-away token stops
   * authenticating at once where the change was made and within 30 seconds
   * everywhere else, on every runtime and with or without a shared cache.
   *
   * Pinned to memory because the entry replaces a single indexed SELECT on
   * `api_keys`: a distributed cache would trade that read for a network
   * round trip, and on Workers the application cache is the database
   * itself. A token no key holds is never remembered (see
   * {@link validate}).
   */
  protected readonly validationCache = $cache<ApiKeyEntity, [string]>({
    provider: "memory",
    name: "api:keys:validation",
    ttl: [30, "seconds"],
  });

  /**
   * Bumped around every revocation so an in-flight validation can tell that
   * the row it just read is already stale.
   *
   * Invalidating the cache is not enough on its own: a validation that read
   * the key *before* the revocation still writes it back afterwards, and the
   * revoked key then authenticates until the entry's ttl ends. The counter
   * is per-isolate, exactly like the cache it guards.
   */
  protected revocationEpoch = 0;

  /**
   * When a usage write was last scheduled for each key, in this isolate.
   *
   * Consulted before `defer()` so a request inside the interval schedules
   * nothing at all. It cannot be the cached row's `lastUsedAt`: `$cache`
   * hands back a copy frozen at the moment the row was read, whose age only
   * grows, so a throttle reading it would write on every cache hit, which is
   * the write this exists to remove.
   *
   * Per-isolate, like the cache and the revocation epoch, so it needs no
   * invalidation: a cold isolate writes once and then throttles. An id only
   * lands here after its key validated, and the map is capped at
   * {@link maxUsageScheduleEntries}, dropping the least recently written.
   */
  protected readonly usageScheduledAt = new Map<string, number>();

  /**
   * How many keys {@link usageScheduledAt} remembers. Past it the least
   * recently written key is forgotten, which costs that key one early write.
   */
  protected readonly maxUsageScheduleEntries = 10_000;

  /**
   * Mark a revocation boundary. Called on both sides of the write so any
   * validation whose read spans it declines to cache its result.
   */
  protected markRevocation(): void {
    this.revocationEpoch++;
  }

  /**
   * Best-effort left join embedding the owner on every admin listing row, so
   * the UI can render `user.email` instead of the bare `userId`. Joins
   * `api_keys.userId` → `users.id`.
   *
   * The `users` entity is resolved from the repository registry at runtime
   * rather than imported: same pattern and same reason as
   * `FileService.resolveCreatorJoin`: the users module already depends on
   * this one (`$realm` wires the key resolver), so a compile-time import here
   * would form a circular dependency. Only applied when the `users` table is
   * actually registered, keeping the module usable standalone with a plain
   * `$issuer`.
   */
  protected resolveOwnerJoin() {
    const usersEntity = this.repositoryProvider
      .getRepositories()
      .find((repo) => repo.entity.name === "users")?.entity;
    if (!usersEntity) {
      return undefined;
    }
    return {
      user: {
        join: usersEntity,
        on: ["userId", usersEntity.cols.id] as ["userId", { name: string }],
      },
    };
  }

  /**
   * Days each expiry preset lives. A year is 365 days, so a cap of 365 admits
   * `"1y"` whatever the calendar says.
   */
  protected readonly expiryPresetDays: Record<
    Exclude<ApiKeyExpiresIn, "never">,
    number
  > = {
    "7d": 7,
    "30d": 30,
    "60d": 60,
    "90d": 90,
    "180d": 180,
    "1y": 365,
  };

  /**
   * Resolve the instant a key expires at, and enforce the expiry policy.
   *
   * Every path that sets a key's expiry goes through here (creation, and
   * rotation), and it lives in the service rather than a controller so that
   * `action.run()` and the MCP transport obey the same rule as HTTP.
   *
   * - `expiresIn` is resolved from the current time (`DateTimeProvider`).
   * - `expiresAt` is taken as given, for programmatic callers.
   * - Neither, or `"never"`, means no expiry: what every key got before the
   *   policy existed, so nothing changes while `maxExpiryDays` is `0`.
   *
   * Under `maxExpiryDays > 0`, an expiry past the cap, `"never"` and an
   * omitted expiry are all refused with a message naming the cap. Refused,
   * never clamped: a key silently shortened looks right when it is created and
   * stops working on a day nobody chose.
   */
  public resolveExpiresAt(input: {
    expiresIn?: ApiKeyExpiresIn;
    expiresAt?: Date;
  }): Date | undefined {
    if (input.expiresIn && input.expiresAt) {
      throw new BadRequestError("Pass either expiresIn or expiresAt, not both");
    }

    const maxDays = this.parameters.get("maxExpiryDays");
    const now = this.dateTimeProvider.nowMillis();
    const dayMillis = 24 * 60 * 60 * 1000;

    let expiresAt = input.expiresAt;
    if (input.expiresIn && input.expiresIn !== "never") {
      const days = this.expiryPresetDays[input.expiresIn];
      expiresAt = new Date(now + days * dayMillis);
    }

    if (maxDays === 0) {
      return expiresAt;
    }

    if (!expiresAt) {
      throw new BadRequestError(
        `API keys must expire within ${maxDays} days: a key without an expiry is not allowed`,
      );
    }

    if (expiresAt.getTime() > now + maxDays * dayMillis) {
      throw new BadRequestError(
        `API keys may not live longer than ${maxDays} days`,
      );
    }

    return expiresAt;
  }

  /**
   * The allowlist a key is created with: entries trimmed and deduplicated,
   * and every one a bare address or a CIDR range.
   *
   * Refused here, naming the entries, rather than stored and discovered at
   * validation: a malformed entry matches nothing, so the key would look
   * right when created and never authenticate from the address it names.
   */
  protected resolveIpAllowlist(entries: string[]): string[] {
    const trimmed = [...new Set(entries.map((entry) => entry.trim()))];
    const invalid = this.ipAllowlist.invalidEntries(trimmed);
    if (invalid.length > 0) {
      throw new BadRequestError(
        `Invalid IP allowlist ${invalid.length === 1 ? "entry" : "entries"}: ${invalid
          .map((entry) => `'${entry.slice(0, 64)}'`)
          .join(
            ", ",
          )}. Use an IPv4 or IPv6 address, or a CIDR range such as 203.0.113.0/24.`,
      );
    }
    return trimmed;
  }

  /**
   * Check a requested permission scope and return what to store: refused,
   * never narrowed.
   *
   * - Every entry is a concrete permission, never a pattern (`project:*`,
   *   `*`): a pattern would widen the key the day a deploy registers a new
   *   permission it covers, and a credential whose reach grows untouched is
   *   what a scope exists to prevent.
   * - Every entry is registered, so a typo cannot mint a key that reaches
   *   nothing and says nothing.
   * - Every entry is within `caller`'s own ceiling, `getPermissions(caller)`,
   *   which is its roles within its realm narrowed by its own scope. A check
   *   against roles alone is the one a scoped caller would escape.
   *
   * A refusal names the offending permission. Silently dropping it would give
   * a key that looks right when it is created and 403s in production a week
   * later.
   */
  protected resolvePermissions(
    requested: string[],
    caller: Pick<UserAccount, "roles" | "permissionScope"> & {
      realm?: string;
    },
  ): string[] {
    const permissions = [...new Set(requested)];
    if (permissions.length === 0) {
      return [];
    }

    const registered = new Set(
      this.securityProvider
        .getPermissions()
        .map((it) => this.securityProvider.permissionToString(it)),
    );
    const grantable = new Set(
      this.securityProvider
        .getPermissions({
          roles: caller.roles ?? [],
          realm: caller.realm,
          permissionScope: caller.permissionScope,
        })
        .map((it) => this.securityProvider.permissionToString(it)),
    );

    for (const permission of permissions) {
      if (permission === "*" || permission.endsWith(":*")) {
        throw new BadRequestError(
          `Permission '${permission}' is a pattern: an API key's scope lists permissions by name`,
        );
      }
      if (!registered.has(permission)) {
        throw new BadRequestError(
          `Permission '${permission}' is not a permission this application declares`,
        );
      }
      if (!grantable.has(permission)) {
        throw new ForbiddenError(
          `Permission '${permission}' is beyond what you may grant to a key`,
        );
      }
    }

    return permissions;
  }

  /**
   * The expiry durations the policy admits, in the enum's order: every preset
   * while `maxExpiryDays` is 0, else those within the cap, and never `"never"`.
   */
  public expiryPresets(): ApiKeyExpiresIn[] {
    const maxDays = this.parameters.get("maxExpiryDays");
    return apiKeyExpiresInSchema.options.filter((preset) => {
      if (maxDays === 0) {
        return true;
      }
      return preset !== "never" && this.expiryPresetDays[preset] <= maxDays;
    });
  }

  /**
   * What a create dialog needs and cannot know, for one caller: the expiry
   * policy (server-only configuration) and the caller's permission ceiling.
   *
   * The ceiling is `SecurityProvider.permissionCatalogueFor(user)` on the
   * calling identity itself, so a scoped caller sees its scope and a UI built
   * from it can only narrow. It takes no userId, admins included.
   *
   * A role the account holds that no longer exists in the code throws
   * `SecurityError`, and that is deliberate: `$secure` throws the same on
   * every permission-checked route, so such an account is already broken
   * everywhere, and swallowing it here would hide that behind a quietly
   * narrow ceiling on one screen.
   */
  public optionsFor(
    user: Pick<UserAccount, "roles" | "permissionScope"> & { realm?: string },
  ): ApiKeyOptionsResponse {
    const presets = this.expiryPresets();
    const configured = this.parameters.get("defaultExpiresIn");

    return {
      expiry: {
        // The configured default when the cap admits it, else the longest
        // preset it does: never a preselection the server then refuses.
        default: presets.includes(configured)
          ? configured
          : presets[presets.length - 1],
        maxDays: this.parameters.get("maxExpiryDays"),
        presets,
      },
      permissions: this.securityProvider.permissionCatalogueFor({
        roles: user.roles ?? [],
        realm: user.realm,
        permissionScope: user.permissionScope,
      }),
    };
  }

  /**
   * Load a key by token hash. Extracted as a seam so the
   * validate-versus-revoke race can be driven deterministically in tests.
   */
  protected async findByTokenHash(hash: string): Promise<ApiKeyEntity | null> {
    return (
      (await this.repo.findOne({
        where: { tokenHash: { eq: hash } },
      })) ?? null
    );
  }

  // -------------------------------------------------------------------------
  // Resolver
  // -------------------------------------------------------------------------

  /**
   * Create an issuer resolver for API key authentication.
   * Lower priority means it runs before JWT resolver.
   *
   * @param options.priority - Priority of this resolver (default: 50, JWT is 100)
   * @param options.prefix - API key prefix to match in Bearer header (default: "ak")
   * @param options.resolveOwner - Called with the key's userId on every
   * validation. Return `undefined` (or `enabled: false`) to refuse the key,
   * so keys stop authenticating the moment their owner is disabled or
   * deleted; an API key must never outlive its account. The returned `roles`
   * cap the key's own stored roles, so a demoted owner's outstanding keys
   * lose the privileges they no longer hold.
   */
  public createResolver(
    options: {
      priority?: number;
      prefix?: string;
      resolveOwner?: (
        userId: string,
      ) => Promise<{ enabled: boolean; roles?: string[] } | undefined>;
    } = {},
  ): IssuerResolver {
    const { priority = 50, prefix = "ak" } = options;
    const prefixPattern = `${prefix}_`;

    return {
      priority,
      onRequest: async (req: ServerRequest) => {
        // Try query param first
        const url = typeof req.url === "string" ? new URL(req.url) : req.url;
        let token = url.searchParams.get("api_key");

        // Try Bearer header - only if token starts with expected prefix
        if (!token) {
          const auth = req.headers.authorization;
          if (auth?.startsWith("Bearer ")) {
            const bearerToken = auth.slice(7);
            if (bearerToken.startsWith(prefixPattern)) {
              token = bearerToken;
            }
          }
        }

        if (!token) {
          return null;
        }

        return this.validate(token, options.resolveOwner, req.ip);
      },
    };
  }

  // -------------------------------------------------------------------------
  // CRUD
  // -------------------------------------------------------------------------

  /**
   * Create a new API key for a user.
   * Returns both the API key entity and the plain token (which is only available once).
   *
   * The expiry is `expiresIn` or `expiresAt`, checked against the expiry
   * policy by {@link resolveExpiresAt}. The permission scope is checked by
   * {@link resolvePermissions} against `caller`.
   *
   * @param options.permissions - Narrow the key below its roles. Empty or
   * omitted is everything the roles allow.
   * @param options.caller - The identity asking, whose own ceiling (roles in
   * its realm, then its permission scope) bounds `permissions`. Pass it
   * whenever there is one: the controller passes `request.user`. Without it
   * the ceiling is `roles` alone, which is right only for trusted code.
   * @param options.expiryNotice - `false` for a key that must never mail its
   * owner the expiry notice: a short-lived key minted by code, which expires
   * by design and is never rotated by hand. It is created with the notice
   * marked as sent, so {@link notifyExpiring} never selects it. A rotation
   * clears the marker, as for any key: the rotated key gets its notice.
   */
  public async create(options: {
    userId: string;
    name: string;
    roles: string[];
    description?: string;
    expiresIn?: ApiKeyExpiresIn;
    expiresAt?: Date;
    prefix?: string;
    permissions?: string[];
    /**
     * Client addresses and CIDR ranges the key may be used from. See
     * `createApiKeyBodySchema.ipAllowlist`, and its `TRUST_PROXY` warning.
     */
    ipAllowlist?: string[];
    /**
     * Whether the owner is told before the key expires. Defaults to `true`.
     */
    expiryNotice?: boolean;
    caller?: Pick<UserAccount, "roles" | "permissionScope"> & {
      realm?: string;
    };
  }): Promise<{ apiKey: ApiKeyEntity; token: string }> {
    const expiresAt = this.resolveExpiresAt(options);
    const permissions = this.resolvePermissions(
      options.permissions ?? [],
      options.caller ?? { roles: options.roles },
    );
    const ipAllowlist = this.resolveIpAllowlist(options.ipAllowlist ?? []);
    const prefix = options.prefix ?? "ak";
    const { token, hash, suffix } = this.mintToken(prefix);

    const apiKey = await this.repo.create({
      userId: options.userId,
      name: options.name,
      description: options.description,
      tokenHash: hash,
      tokenPrefix: prefix,
      tokenSuffix: suffix,
      roles: options.roles,
      permissions,
      ipAllowlist,
      expiresAt: expiresAt?.toISOString(),
      ...(options.expiryNotice === false
        ? { expiryNoticeSentAt: this.dateTimeProvider.nowISOString() }
        : {}),
    });

    this.log.info("API key created", {
      apiKeyId: apiKey.id,
      userId: options.userId,
      name: options.name,
    });

    await this.audits.apiKey.log("create", {
      userId: options.userId,
      resourceType: "api-key",
      resourceId: apiKey.id,
      description: `API key '${apiKey.name}' created`,
      metadata: this.auditMetadata(apiKey, "owner", {
        permissions: apiKey.permissions,
        ipAllowlist: apiKey.ipAllowlist,
        expiresAt: apiKey.expiresAt,
      }),
    });

    return { apiKey, token };
  }

  /**
   * List every API key a user has, newest first, as {@link toView} shapes
   * them.
   *
   * ⚠️ Expired and revoked keys are included, each with its `status`, until
   * the purge job removes them. This used to return live keys only, so the key
   * that stopped working, the one a user comes looking for, could never be
   * shown. Anything that read the length of this list as a count of usable
   * keys now counts dead ones too: filter on `status`.
   */
  public async list(userId: string): Promise<AdminApiKeyResource[]> {
    const rows = await this.repo.findMany({
      where: { userId: { eq: userId } },
      orderBy: { column: "createdAt", direction: "desc" },
    });
    return rows.map((row) => this.toView(row));
  }

  // -------------------------------------------------------------------------
  // Status
  // -------------------------------------------------------------------------

  /**
   * Where a key is in its life. Derived, never stored (see
   * `apiKeyStatusSchema`). Revoked wins over expired.
   *
   * {@link statusWhere} is the same rule as a query; the two sit together so a
   * filter and a badge cannot disagree about a key an hour from its warning
   * window.
   */
  public statusOf(
    apiKey: Pick<ApiKeyEntity, "expiresAt" | "revokedAt">,
  ): ApiKeyStatus {
    if (apiKey.revokedAt) {
      return "revoked";
    }
    if (!apiKey.expiresAt) {
      return "active";
    }

    const now = this.dateTimeProvider.nowMillis();
    const expiresAt = new Date(apiKey.expiresAt).getTime();
    if (expiresAt <= now) {
      return "expired";
    }
    if (expiresAt <= this.warningUntil(now)) {
      return "expiring";
    }
    return "active";
  }

  /**
   * The `where` matching keys in any of these statuses: {@link statusOf} as a
   * query.
   *
   * With `expiryWarningDays: 0` nothing is `expiring`, so asking for it alone
   * matches no key at all.
   */
  public statusWhere(
    statuses: ApiKeyStatus[],
  ): PgQueryWhere<typeof apiKeyEntity.schema> {
    const now = this.dateTimeProvider.nowMillis();
    const nowIso = new Date(now).toISOString();
    const warningIso = new Date(this.warningUntil(now)).toISOString();

    const branches: Array<PgQueryWhere<typeof apiKeyEntity.schema>> = [];
    for (const status of new Set(statuses)) {
      switch (status) {
        case "revoked":
          branches.push({ revokedAt: { isNotNull: true } });
          break;
        case "expired":
          branches.push({
            revokedAt: { isNull: true },
            expiresAt: { lte: nowIso },
          });
          break;
        case "expiring":
          if (warningIso !== nowIso) {
            branches.push({
              revokedAt: { isNull: true },
              expiresAt: { gt: nowIso, lte: warningIso },
            });
          }
          break;
        case "active":
          branches.push({
            revokedAt: { isNull: true },
            or: [
              { expiresAt: { isNull: true } },
              { expiresAt: { gt: warningIso } },
            ],
          });
          break;
      }
    }

    if (branches.length === 0) {
      // A primary key is never null: the honest spelling of "no key".
      return { id: { isNull: true } };
    }
    return branches.length === 1 ? branches[0] : { or: branches };
  }

  /**
   * The end of the expiry warning window, from `now`.
   */
  protected warningUntil(now: number): number {
    const days = this.parameters.get("expiryWarningDays");
    return now + days * 24 * 60 * 60 * 1000;
  }

  /**
   * The one shape every read path returns: an explicit field list with the
   * derived `status`, and never `tokenHash`.
   *
   * Explicit rather than a spread of the row, so a column added to the entity
   * is published only when somebody adds it here, and the hash cannot ride
   * along on a transport whose response schema is not applied. The owner
   * summary the admin listing joins is carried when present.
   */
  public toView(
    apiKey: ApiKeyEntity & { user?: AdminApiKeyResource["user"] },
  ): AdminApiKeyResource {
    return {
      id: apiKey.id,
      userId: apiKey.userId,
      user: apiKey.user ?? undefined,
      name: apiKey.name,
      description: apiKey.description,
      tokenPrefix: apiKey.tokenPrefix,
      tokenSuffix: apiKey.tokenSuffix,
      roles: apiKey.roles,
      permissions: apiKey.permissions ?? [],
      ipAllowlist: apiKey.ipAllowlist ?? [],
      createdAt: apiKey.createdAt,
      lastUsedAt: apiKey.lastUsedAt,
      lastUsedIp: apiKey.lastUsedIp,
      expiresAt: apiKey.expiresAt,
      revokedAt: apiKey.revokedAt,
      rotatedAt: apiKey.rotatedAt,
      usageCount: apiKey.usageCount,
      status: this.statusOf(apiKey),
    };
  }

  // -------------------------------------------------------------------------
  // Admin Operations
  // -------------------------------------------------------------------------

  /**
   * Find all API keys with optional filtering (admin only). Rows carry an
   * owner summary under `user` when the users table is registered: see
   * {@link resolveOwnerJoin}.
   *
   * Typed without `user` on purpose, like `FileService.findFiles`: the join
   * attaches it at runtime and the response schema declares it, while the
   * inferred type of a registry-resolved join is `Record<string, unknown>`,
   * which would conflict with the schema's shaped optional.
   */
  public async findAll(query: {
    userId?: string;
    status?: ApiKeyStatus[];
    page?: number;
    size?: number;
    sort?: string;
  }): Promise<Page<AdminApiKeyResource>> {
    query.sort ??= "-createdAt,-id";

    const where = this.repo.createQueryWhere();

    if (query.userId) {
      where.userId = { eq: query.userId };
    }

    // Explicit statuses select the filter; otherwise revoked keys are hidden.
    if (query.status?.length) {
      where.and = [this.statusWhere(query.status)];
    } else {
      where.revokedAt = { isNull: true };
    }

    const withOwner = this.resolveOwnerJoin();

    const page = await this.repo.paginate(
      query,
      { where, ...(withOwner ? { with: withOwner } : {}) },
      { count: true },
    );

    // The registry-resolved join types `user` as `Record<string, unknown>`;
    // at runtime it is the owner row or absent (see the note above).
    return {
      ...page,
      content: page.content.map((row) =>
        this.toView(
          row as ApiKeyEntity & { user?: AdminApiKeyResource["user"] },
        ),
      ),
    };
  }

  /**
   * One key by id, or a `NotFoundError`.
   *
   * The repository answers a missing row with `DbEntityNotFoundError`, which
   * carries a 404 but is not an `HttpError`: the controllers declare their
   * `errors` (strict mode), so it would reach the caller as a 500.
   */
  protected async getKey(id: string): Promise<ApiKeyEntity> {
    try {
      return await this.repo.getById(id);
    } catch (error) {
      if (error instanceof DbEntityNotFoundError) {
        throw new NotFoundError("API key was not found", { cause: error });
      }
      throw error;
    }
  }

  /**
   * Get an API key by ID (admin only).
   */
  public async getById(id: string): Promise<AdminApiKeyResource> {
    return this.toView(await this.getKey(id));
  }

  /**
   * Revoke any API key (admin only).
   *
   * @param actorId - The admin revoking it, recorded on the audit row.
   */
  public async revokeByAdmin(id: string, actorId?: string): Promise<void> {
    const apiKey = await this.getKey(id);

    if (apiKey.revokedAt) {
      return; // Already revoked
    }

    this.markRevocation();
    await this.validationCache.invalidate(apiKey.tokenHash);

    await this.repo.updateById(id, {
      revokedAt: this.dateTimeProvider.now().toISOString(),
    });

    this.markRevocation();
    await this.validationCache.invalidate(apiKey.tokenHash);

    this.log.info("API key revoked by admin", {
      apiKeyId: id,
      userId: apiKey.userId,
    });

    await this.audits.apiKey.log("revoke", {
      userId: actorId,
      resourceType: "api-key",
      resourceId: id,
      description: `API key '${apiKey.name}' revoked by an admin`,
      metadata: this.auditMetadata(apiKey, "admin"),
    });
  }

  /**
   * Revoke many API keys (admin only). Already-revoked keys are silently
   * skipped. Returns the ids that were actually revoked.
   */
  public async revokeManyByAdmin(
    ids: string[],
    actorId?: string,
    reason = "revoked by an admin",
  ): Promise<string[]> {
    if (ids.length === 0) return [];

    // One parameter per id in each statement, so the ids go in batches the
    // driver can bind (Cloudflare D1 binds 100 per statement).
    const size = this.purgeBatchSize();
    const revoked: string[] = [];
    for (let index = 0; index < ids.length; index += size) {
      const keys = await this.repo.findMany({
        where: { id: { inArray: ids.slice(index, index + size) } },
        columns: ["id", "tokenHash", "revokedAt", "name", "userId"],
      });
      const batch = keys.filter((k) => !k.revokedAt);
      if (batch.length === 0) continue;

      this.markRevocation();
      await Promise.all(
        batch.map((k) => this.validationCache.invalidate(k.tokenHash)),
      );

      await this.repo.updateMany(
        { id: { inArray: batch.map((k) => k.id) } },
        {
          revokedAt: this.dateTimeProvider.now().toISOString(),
        },
      );

      this.markRevocation();
      await Promise.all(
        batch.map((k) => this.validationCache.invalidate(k.tokenHash)),
      );

      // Audited batch by batch, before the next write: a later batch that
      // fails leaves no revoked key without its audit row.
      this.log.info("API keys revoked by admin", { count: batch.length });
      for (const key of batch) {
        await this.audits.apiKey.log("revoke", {
          userId: actorId,
          resourceType: "api-key",
          resourceId: key.id,
          description: `API key '${key.name}' ${reason}`,
          metadata: this.auditMetadata(key, "admin"),
        });
      }
      revoked.push(...batch.map((k) => k.id));
    }
    return revoked;
  }

  /**
   * Revoke every live key a user holds, for a caller that took every other
   * way into the account away (the first email code into an account whose
   * address nobody had proven). Returns the ids revoked.
   */
  public async revokeAllOf(userId: string, reason: string): Promise<string[]> {
    const keys = await this.repo.findMany({
      where: { userId: { eq: userId }, revokedAt: { isNull: true } },
      columns: ["id"],
    });
    return this.revokeManyByAdmin(
      keys.map((k) => k.id),
      undefined,
      reason,
    );
  }

  // -------------------------------------------------------------------------
  // User Operations
  // -------------------------------------------------------------------------

  /**
   * Revoke an API key. Only the owner can revoke their own keys.
   */
  public async revoke(id: string, userId: string): Promise<void> {
    const apiKey = await this.getKey(id);

    if (apiKey.userId !== userId) {
      throw new ForbiddenError("Not your API key");
    }

    // Already revoked: a second revocation would move `revokedAt`, and with it
    // the purge window measured from it.
    if (apiKey.revokedAt) {
      return;
    }

    this.markRevocation();
    await this.validationCache.invalidate(apiKey.tokenHash);

    await this.repo.updateById(id, {
      revokedAt: this.dateTimeProvider.now().toISOString(),
    });

    this.markRevocation();
    await this.validationCache.invalidate(apiKey.tokenHash);

    this.log.info("API key revoked", {
      apiKeyId: id,
      userId,
    });

    await this.audits.apiKey.log("revoke", {
      userId,
      resourceType: "api-key",
      resourceId: id,
      description: `API key '${apiKey.name}' revoked`,
      metadata: this.auditMetadata(apiKey, "owner"),
    });
  }

  /**
   * Replace a key's secret, in place. Only the owner can rotate their own
   * keys, and only from a signed-in session (`sessionOnly` on the route).
   *
   * The renewal path for an expired key: a fresh secret, not a longer life
   * for the old one, which is exactly what an expiry exists to prevent. The
   * row keeps its id, name, description and roles; the token, its expiry
   * (`expiresIn`, else `defaultExpiresIn`, checked by
   * {@link resolveExpiresAt} as on creation) and its usage history start
   * again, since the old history describes a secret that no longer exists.
   *
   * A revoked key cannot be rotated: revocation is final, and it freed the
   * key's name for another live key. An expired key can.
   *
   * Returns the updated key and the plain token, shown once.
   */
  public async rotate(
    id: string,
    userId: string,
    options: { expiresIn?: ApiKeyExpiresIn } = {},
  ): Promise<{ apiKey: ApiKeyEntity; token: string }> {
    const apiKey = await this.getKey(id);

    if (apiKey.userId !== userId) {
      throw new ForbiddenError("Not your API key");
    }

    if (apiKey.revokedAt) {
      throw new BadRequestError("A revoked API key cannot be rotated");
    }

    const expiresAt = this.resolveExpiresAt({
      expiresIn: options.expiresIn ?? this.parameters.get("defaultExpiresIn"),
    });
    const { token, hash, suffix } = this.mintToken(apiKey.tokenPrefix);

    // Bracketed exactly like a revocation, on the OLD hash: a validation that
    // read the pre-rotation row before this write must not cache it after,
    // or the rotated-away token keeps authenticating for the cache's TTL.
    this.markRevocation();
    await this.validationCache.invalidate(apiKey.tokenHash);

    const updated = await this.repo.updateById(id, {
      tokenHash: hash,
      tokenSuffix: suffix,
      expiresAt: expiresAt?.toISOString() ?? sql`NULL`,
      rotatedAt: this.dateTimeProvider.nowISOString(),
      // The history described the old secret. A validation of the old token
      // already in flight may still land its deferred usage write after this
      // reset and leave a count of 1: accepted, the counter is approximate.
      lastUsedAt: sql`NULL`,
      lastUsedIp: sql`NULL`,
      usageCount: 0,
      // A new expiry deserves its own warning.
      expiryNoticeSentAt: sql`NULL`,
    });

    this.markRevocation();
    await this.validationCache.invalidate(apiKey.tokenHash);

    // Or the fresh secret inherits the old one's usage write suppression.
    this.usageScheduledAt.delete(id);

    this.log.info("API key rotated", { apiKeyId: id, userId });

    await this.audits.apiKey.log("rotate", {
      userId,
      resourceType: "api-key",
      resourceId: id,
      description: `API key '${apiKey.name}' rotated`,
      metadata: this.auditMetadata(apiKey, "owner", {
        expiresAt: updated.expiresAt,
      }),
    });

    return { apiKey: updated, token };
  }

  // -------------------------------------------------------------------------
  // Validation
  // -------------------------------------------------------------------------

  /**
   * Validate an API key token and return user info if valid.
   *
   * @param resolveOwner - Optional per-request owner check; a false return
   * refuses the key (owner disabled or deleted).
   * @param ip - The client address of the request being authenticated,
   * checked against the key's `ipAllowlist` and recorded as its `lastUsedIp`. Pass it whenever the request is at
   * hand: the issuer resolver runs in `server:request:before`, before the router
   * stores the request, so the fallback (the stored request's IP) only
   * reaches a caller inside a route handler.
   */
  public async validate(
    token: string,
    resolveOwner?: (
      userId: string,
    ) => Promise<{ enabled: boolean; roles?: string[] } | undefined>,
    ip?: string,
  ): Promise<UserInfo | null> {
    // Quick check for API key format
    if (!token.includes("_")) {
      return null;
    }

    const hash = this.hashToken(token);

    // Try cache first
    let apiKey: ApiKeyEntity | null | undefined =
      await this.validationCache.get(hash);

    // If not in cache, look up in database
    if (apiKey === undefined) {
      // Snapshot BEFORE the read: if a revocation lands while this query is
      // in flight, the row we get back is already stale and must not be
      // cached. `invalidate()` alone could not prevent that: it runs before
      // our `set`, so the write simply resurrected the pre-revocation row and
      // the revoked key kept authenticating for the entry's whole ttl.
      const epoch = this.revocationEpoch;

      apiKey = await this.findByTokenHash(hash);

      // Only a row is remembered. The token comes from an unauthenticated
      // caller, so an entry per unknown token is a cache anybody can grow
      // without bound, one entry and one timer per guess.
      if (apiKey && epoch === this.revocationEpoch) {
        await this.validationCache.set(hash, apiKey);
      }
    }

    if (!apiKey) {
      return null;
    }

    // Check revocation
    if (apiKey.revokedAt) {
      return null;
    }

    // Check expiration
    if (
      apiKey.expiresAt &&
      this.dateTimeProvider.now().isAfter(apiKey.expiresAt)
    ) {
      return null;
    }

    // The caller's `ip` comes first: the resolver calls this from
    // `server:request:before`, before the router stores the request.
    const clientIp = ip ?? this.alepha.store.get("alepha.http.request")?.ip;

    // Before the owner lookup and before any usage is recorded: a request
    // from an address the key does not admit is not a use of the key. An
    // unknown address refuses a restricted key, so a direct call that passes
    // no IP fails closed.
    if (
      apiKey.ipAllowlist?.length &&
      !this.ipAllowlist.allows(apiKey.ipAllowlist, clientIp)
    ) {
      this.log.warn("API key refused: client address not in its allowlist", {
        apiKeyId: apiKey.id,
        userId: apiKey.userId,
        // Client-chosen under `TRUST_PROXY`, so bounded before it is logged.
        ip: clientIp === undefined ? null : clientIp.slice(0, 64),
      });
      return null;
    }

    // A key must never outlive its account: refuse when the owner is
    // disabled or deleted. Deliberately NOT cached: revocation must be
    // visible immediately.
    let roles = apiKey.roles;
    if (resolveOwner) {
      const owner = await resolveOwner(apiKey.userId);
      if (!owner?.enabled) {
        this.log.info("API key refused: owner is disabled or deleted", {
          apiKeyId: apiKey.id,
          userId: apiKey.userId,
        });
        return null;
      }

      // Cap the key's stored roles by what the owner holds *now*. The stored
      // set is a snapshot from creation time, so without this a key minted
      // while its owner was an admin keeps granting admin after they are
      // demoted, making demotion meaningless while any key is outstanding.
      // Intersecting (rather than replacing) preserves least privilege: a
      // deliberately narrow key never widens when its owner is promoted.
      if (owner.roles) {
        const live = new Set(owner.roles);
        roles = roles.filter((role) => live.has(role));
      }
    }

    // Record usage without holding up the request. The provider keeps the
    // write alive past the response on Workers (`waitUntil`), flushes it on
    // stop, and logs a failure. The IP is resolved now, so the deferred task
    // depends on nothing but its arguments.
    //
    // Throttled to one write per key per `usageWriteIntervalMinutes`, decided
    // here rather than inside `updateUsage`, so a throttled request hands the
    // provider (and `waitUntil`) nothing.
    if (this.shouldRecordUsage(apiKey.id)) {
      this.background.defer(() => this.updateUsage(apiKey.id, clientIp));
    }

    // The marker is what tells every route downstream that this identity is
    // a machine credential and not a signed-in session.
    // Second, independent cap: the key's own permission scope, applied by
    // every permission check after the roles above. An EMPTY column is no
    // scope at all (every key created before scopes existed has one), and
    // must become `undefined`, never `[]`, which would admit nothing.
    const permissionScope = apiKey.permissions?.length
      ? apiKey.permissions
      : undefined;

    return {
      id: apiKey.userId,
      roles,
      permissionScope,
      credential: { type: "api-key", id: apiKey.id },
    };
  }

  /**
   * Whether this validation schedules a usage write, recording the moment
   * when it does.
   *
   * Recorded when the write is scheduled, not when it finishes: a write that
   * fails then suppresses the next one for an interval, which is the right
   * trade for an approximate counter and keeps completion out of the map.
   * `usageWriteIntervalMinutes: 0` writes on every call, as before.
   */
  protected shouldRecordUsage(apiKeyId: string): boolean {
    const intervalMinutes = this.parameters.get("usageWriteIntervalMinutes");
    if (intervalMinutes === 0) {
      return true;
    }

    const now = this.dateTimeProvider.nowMillis();
    const last = this.usageScheduledAt.get(apiKeyId);
    if (last !== undefined && now - last < intervalMinutes * 60 * 1000) {
      return false;
    }

    // Re-inserted so the Map's insertion order is least recently written
    // first, which is what the cap below evicts.
    this.usageScheduledAt.delete(apiKeyId);
    this.usageScheduledAt.set(apiKeyId, now);
    if (this.usageScheduledAt.size > this.maxUsageScheduleEntries) {
      const oldest = this.usageScheduledAt.keys().next();
      if (!oldest.done) {
        this.usageScheduledAt.delete(oldest.value);
      }
    }

    return true;
  }

  // -------------------------------------------------------------------------
  // Retention
  // -------------------------------------------------------------------------

  /**
   * Most batches one purge window deletes per run.
   *
   * A cap, not a drain, for the same reason as the session purge
   * (`UserJobs.maxBatchesPerRun`): the day retention is switched on in an
   * application that has minted keys for a year, the first run meets the
   * whole backlog, and on Cloudflare D1's free plan a run past the daily
   * row-write limit fails everything until midnight UTC. The next run takes
   * the rest.
   */
  protected readonly maxPurgeBatchesPerRun = 10;

  /**
   * Rows one purge batch selects and deletes: 1000, or fewer when the driver
   * binds fewer parameters per statement (90 on D1).
   */
  protected purgeBatchSize(): number {
    return Math.min(1000, this.repo.provider.maxBoundParameters - 10);
  }

  /**
   * Delete the keys past their retention window, and say how many each
   * window took.
   *
   * Two windows, applied independently, each disabled by `0`:
   * `purgeRevokedAfterDays` from `revokedAt`, then `purgeExpiredAfterDays`
   * from `expiresAt`. A key matching either is deleted, and counted under the
   * first window that took it. An active key matches neither, however old.
   *
   * No validation cache invalidation, deliberately: every purged key was
   * already refused by `validate()` on its `revokedAt` or `expiresAt`, so a
   * cached copy of it authenticates nothing, and a purged row's hash simply
   * stops being found. A loop invalidating every purged hash would add a
   * cache round trip per row for no change in what any request gets.
   */
  public async purgeDeadKeys(): Promise<{ expired: number; revoked: number }> {
    const now = this.dateTimeProvider.nowMillis();
    const dayMillis = 24 * 60 * 60 * 1000;
    const revokedDays = this.parameters.get("purgeRevokedAfterDays");
    const expiredDays = this.parameters.get("purgeExpiredAfterDays");

    const revoked =
      revokedDays > 0
        ? await this.purgeInBatches({
            revokedAt: {
              lt: new Date(now - revokedDays * dayMillis).toISOString(),
            },
          })
        : 0;

    const expired =
      expiredDays > 0
        ? await this.purgeInBatches({
            expiresAt: {
              lt: new Date(now - expiredDays * dayMillis).toISOString(),
            },
          })
        : 0;

    if (revoked + expired > 0) {
      this.log.info("Dead API keys purged", { expired, revoked });

      // One row per run, not per key: each key already has its create and
      // revoke rows, in the table kept longest.
      await this.audits.apiKey.log("purge", {
        resourceType: "api-key",
        description: `${revoked + expired} API key(s) past their retention window purged`,
        metadata: { expired, revoked },
      });
    }

    return { expired, revoked };
  }

  /**
   * Warn the owners of keys entering their expiry warning window, once per
   * key, and say how many were warned.
   *
   * Selects live keys expiring within `expiryWarningDays` whose notice has
   * not gone out, soonest first, in the purge's bounded batches. Each owner is
   * read through the same registry-resolved `users` join the admin listing
   * uses (this module does not import `alepha/api/users`).
   *
   * `expiryNoticeSentAt` is the marker that keeps it to one notice rather
   * than one a day for the whole window. A key whose owner has no email is
   * marked too, or it would be selected again every day and hold a batch.
   *
   * Does nothing when `ApiKeyNotifications` is not registered (the
   * notifications module is optional), or when the warning is off.
   */
  public async notifyExpiring(): Promise<number> {
    const warningDays = this.parameters.get("expiryWarningDays");
    if (warningDays === 0 || !this.alepha.has(ApiKeyNotifications)) {
      return 0;
    }
    const notifications = this.alepha.inject(ApiKeyNotifications);

    const now = this.dateTimeProvider.nowMillis();
    const nowIso = new Date(now).toISOString();
    const until = new Date(this.warningUntil(now)).toISOString();
    const withOwner = this.resolveOwnerJoin();
    const size = this.purgeBatchSize();
    let notified = 0;

    for (let batch = 0; batch < this.maxPurgeBatchesPerRun; batch++) {
      const rows = (await this.repo.findMany({
        where: {
          revokedAt: { isNull: true },
          expiryNoticeSentAt: { isNull: true },
          expiresAt: { gt: nowIso, lte: until },
        },
        limit: size,
        orderBy: { column: "expiresAt", direction: "asc" },
        ...(withOwner ? { with: withOwner } : {}),
      })) as Array<ApiKeyEntity & { user?: { email?: string } }>;
      if (rows.length === 0) {
        break;
      }

      for (const row of rows) {
        const email = row.user?.email;
        if (!email || !row.expiresAt) {
          continue;
        }
        const daysLeft = Math.max(
          1,
          Math.ceil(
            (new Date(row.expiresAt).getTime() - now) / (24 * 3600 * 1000),
          ),
        );
        await notifications.expiring.push({
          contact: email,
          variables: {
            email,
            name: row.name,
            tokenSuffix: row.tokenSuffix,
            daysLeft,
          },
        });
        notified++;
      }

      await this.repo.updateMany(
        { id: { inArray: rows.map((row) => row.id) } },
        { expiryNoticeSentAt: nowIso },
      );

      if (rows.length < size) {
        break;
      }
    }

    if (notified > 0) {
      this.log.info("API key expiry notices sent", { notified });
    }
    return notified;
  }

  /**
   * Delete the keys matching `where` in bounded batches, oldest first:
   * select ids with a limit, delete by id, stop at a short batch or at
   * {@link maxPurgeBatchesPerRun}. Two statements per batch because
   * `deleteMany` takes no limit and PostgreSQL has no `DELETE ... LIMIT`.
   */
  protected async purgeInBatches(
    where: PgQueryWhere<typeof apiKeyEntity.schema>,
  ): Promise<number> {
    const size = this.purgeBatchSize();
    let deleted = 0;

    for (let batch = 0; batch < this.maxPurgeBatchesPerRun; batch++) {
      const rows = await this.repo.findMany({
        where,
        columns: ["id"],
        limit: size,
        orderBy: { column: "createdAt", direction: "asc" },
      });
      if (rows.length === 0) {
        break;
      }

      await this.repo.deleteMany({
        id: { inArray: rows.map((row) => row.id) },
      });
      deleted += rows.length;

      if (rows.length < size) {
        break;
      }
    }

    return deleted;
  }

  /**
   * Update usage statistics for an API key.
   *
   * An IP the column cannot hold is not written, and the row keeps the one it
   * had. Under `TRUST_PROXY` (the default) it can come verbatim from a header
   * the client sets, and a value the column refuses fails the whole write, so
   * one oversized `X-Real-IP` would hide the key's `lastUsedAt` and
   * `usageCount`.
   */
  protected async updateUsage(id: string, ip?: string): Promise<void> {
    const ipFits = apiKeyEntity.schema.shape.lastUsedIp.safeParse(ip).success;

    await withAuthorizedContext(this.alepha, () =>
      this.repo.updateById(id, {
        lastUsedAt: this.dateTimeProvider.now().toISOString(),
        lastUsedIp: ipFits ? ip : undefined,
        usageCount: sql`${this.repo.table.usageCount} + 1`,
      }),
    );
  }

  /**
   * A new plain token under `prefix`, with the hash stored in its place and
   * the suffix shown to identify it.
   */
  protected mintToken(prefix: string): {
    token: string;
    hash: string;
    suffix: string;
  } {
    const random = randomBytes(24).toString("base64url");
    const token = `${prefix}_${random}`;
    return { token, hash: this.hashToken(token), suffix: token.slice(-8) };
  }

  /**
   * What an audit row says about a key: which one, whose, and who acted.
   * Built from an explicit list so neither the token nor its hash can ride
   * along.
   */
  protected auditMetadata(
    apiKey: Pick<ApiKeyEntity, "name" | "userId">,
    actor: "owner" | "admin",
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return { name: apiKey.name, ownerId: apiKey.userId, actor, ...extra };
  }

  /**
   * Hash a token using SHA-256.
   */
  protected hashToken(token: string): string {
    return createHash("sha256").update(token).digest("hex");
  }
}
