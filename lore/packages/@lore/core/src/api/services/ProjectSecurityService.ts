import { ProjectForbiddenError } from "@alepha/lore/client";
import { $inject, Alepha } from "alepha";
import { organizationMembers, RankService } from "alepha/api/organizations";
import { users } from "alepha/api/users";
import { $repository, DbCacheProvider } from "alepha/orm";
import {
  ResourceGateMemoProvider,
  SecurityProvider,
  type UserAccountToken,
} from "alepha/security";
import { BadRequestError, ForbiddenError } from "alepha/server";

import {
  type ProjectCapability,
  projectCapabilities,
} from "../entities/projectCapabilities.ts";
import { type Project, projects } from "../entities/projects.ts";
import type { CapabilityKey } from "../schemas/capabilityKeySchema.ts";
import { CapabilityRegistry } from "../schemas/CapabilityRegistry.ts";

/**
 * Project access gates.
 *
 * Deliberately separate from `AppSecurityProvider`, which declares the
 * `$realm`. `$realm` registers services into the container from inside a
 * class-field initializer, so anything that both declares it *and* is widely
 * injected becomes a hub in the dependency graph — `LoreFileAccessProvider`
 * needs a membership check, and injecting the realm-declaring class from
 * there closed a loop back into its own construction.
 *
 * Authorization is domain logic; realm configuration is infrastructure. They
 * do not belong in one class.
 *
 * ## It no longer performs the check
 *
 * `assertMember` and `assertOwner` are **gone**. This class SUPPLIES the gate
 * (`projects` and `members`, which `$ownsProject` joins declaratively in a
 * `use:` array) and nothing more: a gate in `use:` cannot be forgotten the way
 * a missing line in a handler can, it runs before the handler on every
 * transport including MCP, and it hands the rows it read to the handler
 * instead of making it query them again.
 *
 * The handful of call sites a middleware genuinely cannot serve - a file route
 * deciding per bucket, a closure handed to another module, a resolver keyed on
 * a slug - ask `RankService.can` / `assert` instead, each naming the
 * permission it needs. Grep for `ranks: imperative`.
 *
 * {@link isMember} / {@link isMemberById} are not going anywhere: they answer
 * questions that are not gates (exempting a member from the feedback rate
 * limit, handing a quest to somebody else).
 *
 * ⚠️ Both lost their `project.createdBy === userId` branch. After #Q1927's
 * backfill every creator holds a membership row, so membership means exactly
 * "a `members` row exists" - and `createdBy` records who created the project
 * and is never an authorization input again.
 */
export class ProjectSecurityService {
  protected readonly alepha = $inject(Alepha);
  projects = $repository(projects);
  members = $repository(organizationMembers);
  /**
   * The project's enabled capabilities, one row per enabled key.
   *
   * Declared here rather than beside a caller because this is where the
   * cached read lands: capabilities are configuration, exactly what
   * `features.*` was, so they take the project row's treatment above rather
   * than membership's.
   */
  capabilities = $repository(projectCapabilities);
  protected readonly registry = $inject(CapabilityRegistry);
  protected readonly dbCache = $inject(DbCacheProvider);
  protected readonly users = $repository(users);

  /**
   * Which projects this user OWNS and that still exist.
   *
   * ⚠️ **The one definition of "how many projects do you own", and it has to
   * be one.** It was written twice and the two disagreed in production: the
   * create path counted owner membership rows with no join, the Home
   * overview derived its `canCreate` from the project list, which filters
   * soft-deleted rows. A user with 8 live projects and 7 deleted ones was
   * told they could create (8 < 10) and refused at submit (15 >= 10) - the
   * "it only fails at the end" report (feedback #P2133).
   *
   * A SET rather than a count, so the Home page can answer the per-row Owner
   * badge from the same read instead of running a second one that could
   * disagree with the number beside it.
   *
   * ⚠️ Owner ROWS, never `projects.createdBy`. The creator column stopped
   * being an authorization input in epic #E39, and after an ownership
   * transfer a quota counting it charges the giver forever and the receiver
   * nothing.
   *
   * ⚠️ Two reads rather than a join: `organization_members` keys on
   * `organizationId`, so the second read resolves `organizationId -> projectId`
   * while `findMany` applies the soft-delete scope to exclude deleted projects
   * (`ProjectDeletionService` deletes the project and its memberships
   * atomically since #Q5473).
   */
  async ownedProjectIds(userId: string): Promise<Set<number>> {
    const owned = await this.members.findMany({
      where: {
        userId: { eq: userId },
        rank: { eq: "owner" },
      },
    });

    const organizationIds = [
      ...new Set(owned.map((row) => row.organizationId)),
    ];
    if (organizationIds.length === 0) {
      // ⚠️ `inArray: []` THROWS rather than matching nothing, and a brand-new
      // account is exactly the caller that reaches this.
      return new Set();
    }

    const alive = await this.projects.findMany({
      where: { organizationId: { inArray: organizationIds } },
      columns: ["id"],
    });

    return new Set(alive.map((row) => row.id));
  }

  async ownedOrganizationIds(userId: string): Promise<string[]> {
    const projectIds = await this.ownedProjectIds(userId);
    if (projectIds.size === 0) return [];
    const alive = await this.projects.findMany({
      where: { id: { inArray: [...projectIds] } },
      columns: ["organizationId"],
    });
    return alive.flatMap((project) =>
      project.organizationId ? [project.organizationId] : [],
    );
  }
  protected readonly memo = $inject(ResourceGateMemoProvider);

  /**
   * How long the gate's project read may be served from the ORM's in-memory
   * query cache.
   *
   * This one row is read by EVERY project-scoped request in the app —
   * same query, same params — so it is the highest-value cacheable read
   * there is. Writes through `projects` invalidate the whole table's
   * entries automatically (`Repository` calls `invalidateTable` on every
   * mutation path), so the window only ever applies to a write made by a
   * DIFFERENT process: `DbCacheProvider` is a per-process `Map`, and on
   * Workers that means per isolate.
   *
   * 30s is what that cross-isolate staleness is worth here. The values it
   * gates are settings such as `retentionDays` — a settings change
   * taking up to half a minute to reach another isolate is fine. The
   * capability read below takes the same window, for the same reason: it is
   * configuration, not membership.
   */
  public static readonly PROJECT_CACHE_TTL_MS = 30_000;

  /**
   * Request-memo key prefix for {@link capabilitiesOf}.
   *
   * Namespaced rather than a bare id: the memo `Map` is shared with `$owns`,
   * which keys its own authority and membership reads into the same store.
   */
  public static readonly CAPABILITY_MEMO_PREFIX = "lore.projectCapabilities:";

  /**
   * Request-memo key prefix for {@link permissionsIn} (#Q5391).
   */
  public static readonly PERMISSIONS_MEMO_PREFIX = "lore.projectPermissions:";

  async organizationIdOf(projectId: number): Promise<string> {
    const project = await this.projects.getOne(
      { where: { id: { eq: projectId } } },
      { cache: { ttl: ProjectSecurityService.PROJECT_CACHE_TTL_MS } },
    );
    return project.organizationId!;
  }

  /**
   * `RankService.assert` in a project the request's path does not name: the
   * borrower of a loan, the target of a move. A refusal names that project
   * and its owners to a member of it (a stranger reads the id it sent), so
   * the reader asks the right person:
   * the rank's own sentence says "this project", and the CLI would otherwise
   * prefix it with the project the command named, which is the other one.
   *
   * The sentence starts `Project <slug>, <role>:`, which the CLI's
   * `LoreRefusals` reads as a sentence that already names its project.
   *
   * ⚠️ ranks: imperative. Resolved here, not with `$inject`: `RankService`
   * reads the policy provider, which injects this class.
   */
  async assertRankIn(
    projectId: number,
    permission: string,
    user: UserAccountToken,
    role: string,
  ): Promise<void> {
    const project = await this.projects.getOne(
      { where: { id: { eq: projectId } } },
      { cache: { ttl: ProjectSecurityService.PROJECT_CACHE_TTL_MS } },
    );
    try {
      await this.alepha
        .inject(RankService)
        .assert(project.organizationId!, permission, user);
    } catch (error) {
      if (!(error instanceof ForbiddenError)) throw error;
      const member = await this.members.findOne({
        where: {
          organizationId: { eq: project.organizationId! },
          userId: { eq: user.id },
        },
      });
      // A stranger is told the id it sent, never the slug or the owners: the
      // id is all a loan's body names, and a private project stays unnamed.
      const named = member && project.slug ? project.slug : `#${project.id}`;
      const owners = member ? await this.ownersOf(project.organizationId!) : [];
      const sentence = owners.length
        ? error.message.replace(
            /Ask the project owner\.$/,
            `Ask its owner (${owners.join(", ")}).`,
          )
        : error.message;
      throw new ProjectForbiddenError(
        { project: named, role },
        { message: `Project ${named}, ${role}: ${sentence}` },
      );
    }
  }

  /**
   * The usernames of an organization's owners, for a refusal told to one of
   * its members.
   */
  protected async ownersOf(organizationId: string): Promise<string[]> {
    const rows = await this.members.findMany({
      where: { organizationId: { eq: organizationId }, rank: { eq: "owner" } },
    });
    if (rows.length === 0) return [];
    const people = await this.users.findMany({
      where: { id: { inArray: rows.map((row) => row.userId) } },
      columns: ["id", "username"],
    });
    return people
      .map((person) => person.username)
      .filter((name): name is string => !!name)
      .sort();
  }

  /**
   * Whether the caller passes a project's membership check without being a
   * member: only an identity BUILT unrestricted (the system user, a sweep's
   * writer, `run(..., { user })` with `ownership: false`).
   *
   * ⚠️ An instance admin is NOT one (#Q4538). Their role's `*` grant answers
   * `ownership: false` to a permission check, and that answer opens nothing
   * inside a project: an admin who is not a member gets the 404 anybody else
   * gets, and joins from /admin, in plain sight, to get in. The gate does the
   * same with `privileged: "identity"` (`$ownsProject`).
   */
  public bypassesMembership(
    user: Pick<UserAccountToken, "id" | "ownership">,
  ): boolean {
    return (
      this.alepha
        .inject(SecurityProvider)
        .identityOwnership(user as UserAccountToken) === false
    );
  }

  /**
   * The caller as a project sees them: the same identity, with a role's
   * unrestricted answer dropped, so `RankService.can` and `assert` read an
   * instance admin's rank like anybody else's (#Q4538). An identity built
   * unrestricted keeps its `ownership: false`.
   */
  public asProjectCaller(user: UserAccountToken): UserAccountToken {
    const security = this.alepha.inject(SecurityProvider);
    return security.withOwnershipDecision(
      user,
      security.identityOwnership(user),
    );
  }

  /**
   * Non-throwing **literal** membership check — `true` when the caller created
   * the project or holds a membership in it.
   *
   * Deliberately does NOT honor the `user.ownership` privileged-identity
   * bypass: that bypass governs *access*
   * (a privileged admin may read member-gated data), whereas this answers
   * "does the caller *belong* to this project?". Used to branch on membership
   * (e.g. exempting members from the feedback rate limit), not to gate access.
   */
  async isMember(projectId: number, user: UserAccountToken): Promise<boolean> {
    const project = await this.projects.findOne({
      where: { id: { eq: projectId } },
    });
    if (!project) {
      return false;
    }
    const member = await this.members.findOne({
      where: {
        organizationId: { eq: project.organizationId! },
        userId: { eq: user.id },
      },
    });
    return !!member;
  }

  /**
   * Membership by raw user id, for questions about **somebody else**.
   *
   * {@link isMember} answers "does the caller belong here" and takes a
   * token; this answers "does that person belong here", which is what
   * handing a quest over needs — the caller is authorized, the assignee is
   * the one being checked. Same literal rule: creator, or a membership row.
   *
   * Deliberately not folded into `isMember` with a union parameter: the two
   * are asked in different situations and conflating them is how a check
   * ends up validating the wrong subject.
   */
  async isMemberById(projectId: number, userId: string): Promise<boolean> {
    const project = await this.projects.findOne({
      where: { id: { eq: projectId } },
    });
    if (!project) {
      return false;
    }
    const member = await this.members.findOne({
      where: {
        organizationId: { eq: project.organizationId! },
        userId: { eq: userId },
      },
    });
    return !!member;
  }

  /**
   * Whether a project member's RANK grants `permission`, by raw user id: a
   * question about somebody else (an assignee, a mention), never the caller.
   *
   * Membership is not trust (#Q3648): a member on the Viewer rank writes
   * nothing, so a check that trusts membership trusts too much. Read a
   * permission instead.
   *
   * ⚠️ Not `RankService.can`: that answers from the request's resolved rank
   * when the organization matches, which is the CALLER's, and would validate
   * the wrong subject. `RankService` is resolved here rather than injected:
   * it reads the policy provider, which injects this service.
   */
  async holds(
    projectId: number,
    userId: string,
    permission: string,
    organizationId?: string,
  ): Promise<boolean> {
    const permissions = await this.permissionsIn(
      projectId,
      userId,
      organizationId,
    );
    return this.grants(permissions, permission);
  }

  /**
   * Whether an already-loaded permission list from {@link permissionsIn}
   * grants `permission` (#Q5391).
   */
  grants(permissions: string[] | undefined, permission: string): boolean {
    return (
      permissions !== undefined &&
      this.alepha.inject(RankService).grants(permissions, permission)
    );
  }

  /**
   * The permissions `userId`'s rank stores in this project, or `undefined`
   * when they are not a member. Read from the member row, never from the
   * request's resolved rank, for the reason {@link holds} gives.
   *
   * Memoized per request via `ResourceGateMemoProvider` so multiple
   * permission checks in one request share one lookup (#Q5391).
   *
   * @param organizationId this project's organization, from a caller that
   *   holds the project's row: a transaction reads past the cache.
   */
  async permissionsIn(
    projectId: number,
    userId: string,
    organizationId?: string,
  ): Promise<string[] | undefined> {
    return this.memo.resolve(
      `${ProjectSecurityService.PERMISSIONS_MEMO_PREFIX}${projectId}:${userId}`,
      async () => {
        const organization =
          organizationId ??
          (
            await this.projects.findOne(
              { where: { id: { eq: projectId } } },
              { cache: { ttl: ProjectSecurityService.PROJECT_CACHE_TTL_MS } },
            )
          )?.organizationId;
        if (!organization) return undefined;
        // The gate's own entry: about the caller, it read the row already.
        const member = await this.memo.resolve(
          ResourceGateMemoProvider.membershipKey({
            table: this.members.tableName,
            resourceColumn: "organizationId",
            resourceId: organization,
            userColumn: "userId",
            userId,
          }),
          () =>
            this.members.findOne({
              where: {
                organizationId: { eq: organization },
                userId: { eq: userId },
              },
            }),
        );
        if (!member) return undefined;
        return (
          (await this.alepha
            .inject(RankService)
            .permissionsOf(organization, member.rank ?? "member")) ?? []
        );
      },
    );
  }

  /**
   * Which capabilities this project has turned on, and the options inside
   * each.
   *
   * One query on `project_capabilities`, never a join onto `projects`: the
   * project row is read through a keyed `getOne` whose cache entry the whole
   * application shares, and a join changes that key. Two statements, both
   * cheap, is the shape Ranks then hangs its own definitions read off - two
   * tables belonging to two modules, issued concurrently rather than joined,
   * because a cross-module join is what folio #F104 rule 3 forbids.
   *
   * Two layers of caching, and they answer different questions:
   *
   * - **30 s TTL**, the same window the gate's project read takes.
   *   Capabilities are configuration, exactly what `features.*` was, so they
   *   get the project row's treatment and not membership's - membership is
   *   revocable and deliberately never cached. `Repository` invalidates the
   *   table on every mutation, so this window only ever applies to a write
   *   made by another isolate, a settings change taking up to half a minute
   *   to reach it.
   * - **The request memo**, so a page that loads seven things at once pays for
   *   this once rather than seven times. It stores the in-flight promise, so
   *   batch entries that start concurrently all await the first one's query
   *   instead of each missing a cache nothing has filled yet.
   *
   * A project with no row at all comes back `{}`, which is a legal state:
   * every capability may be turned off, and a project that has none must still
   * work. That is the test that the modularity is real.
   */
  async capabilitiesOf(projectId: number): Promise<ProjectCapabilitySet> {
    const rows = await this.capabilityRowsOf(projectId);
    return this.toCapabilitySet(rows);
  }

  /**
   * {@link capabilitiesOf} for several projects, in one statement: a project
   * with none has an empty set.
   */
  async capabilitiesOfMany(
    projectIds: number[],
  ): Promise<Map<number, ProjectCapabilitySet>> {
    const rows = await this.capabilityRowsForProjects(projectIds);
    return new Map(
      projectIds.map((id) => [id, this.toCapabilitySet(rows.get(id) ?? [])]),
    );
  }

  /**
   * Fold raw `project_capabilities` rows into the normalized set of enabled
   * capabilities and their options.
   */
  protected toCapabilitySet(rows: ProjectCapability[]): ProjectCapabilitySet {
    const set: ProjectCapabilitySet = {};
    for (const row of rows) {
      // A row this build has no descriptor for is skipped rather than thrown
      // on: a rollback must not make every project unreadable.
      if (!this.registry.find(row.key)) continue;
      set[row.key] = this.registry.optionsOf(row.key, row.options);
    }
    return set;
  }

  /**
   * Drop the request-scoped capability memo for `projectId`, so a subsequent
   * read inside the same request queries the current rows.
   */
  public invalidateCapabilityMemo(projectId: number): void {
    this.memo.delete(
      `${ProjectSecurityService.CAPABILITY_MEMO_PREFIX}${projectId}`,
    );
  }

  /**
   * Whether `projectId` has `key` (and `option`, when given) enabled,
   * re-reading uncached DB rows when the cached lookup is negative (#Q5631).
   *
   * `DbCacheProvider` is a per-process map with a 30s TTL: when another
   * replica just enabled a capability, this replica's cached rows still omit
   * it until the invalidation topic arrives or the TTL expires. Re-reading
   * uncached on a negative hit costs zero extra queries on the enabled hot
   * path and eliminates stale 404/400 refusals across replicas.
   */
  async hasCapabilityOrRefresh(
    projectId: number,
    key: CapabilityKey,
    option?: string,
  ): Promise<boolean> {
    const set = await this.capabilitiesOf(projectId);
    if (this.matchesCapability(set, key, option)) {
      return true;
    }

    const freshRows = await this.capabilities.findMany({
      where: { projectId: { eq: projectId } },
    });
    const freshSet = this.toCapabilitySet(freshRows);
    if (!this.matchesCapability(freshSet, key, option)) {
      return false;
    }

    // Another process enabled this capability while our per-process cache
    // still held pre-write rows: evict the stale table cache and update this
    // request's memo so sibling checks in the same request see the fresh rows.
    await this.dbCache.invalidateTable(this.capabilities.tableName);
    this.memo.replace(
      `${ProjectSecurityService.CAPABILITY_MEMO_PREFIX}${projectId}`,
      Promise.resolve(freshRows),
    );
    return true;
  }

  protected matchesCapability(
    set: ProjectCapabilitySet,
    key: CapabilityKey,
    option?: string,
  ): boolean {
    return option
      ? this.capabilityOption(set, key, option)
      : this.hasCapability(set, key);
  }

  /**
   * The rows themselves, for the callers that need `enabledAt` too - the
   * project resource, and the activity feed.
   *
   * This is where the query, the window and the memo actually live;
   * {@link capabilitiesOf} folds these into the shape a gate wants, so the two
   * callers share one read rather than issuing two.
   */
  async capabilityRowsOf(projectId: number): Promise<ProjectCapability[]> {
    return this.memo.resolve(
      `${ProjectSecurityService.CAPABILITY_MEMO_PREFIX}${projectId}`,
      () =>
        this.capabilities.findMany(
          { where: { projectId: { eq: projectId } } },
          { cache: { ttl: ProjectSecurityService.PROJECT_CACHE_TTL_MS } },
        ),
    );
  }

  /**
   * Every listed project's rows, in ONE query.
   *
   * The Home page reads a member's whole project list and the create menu,
   * the sidebar and each card all want the capability set. Reading it per row
   * is N database round trips for a list that already exists in memory - the
   * same shape `AreaService.countByProjectIds` and `openQuests.countByProject`
   * were written to avoid on this exact endpoint.
   *
   * ⚠️ Guarded on the empty list: `inArray: []` throws rather than matching
   * nothing, so a user with no projects would take the whole page down.
   *
   * Deliberately NOT memoized per project id. A list read answers for many
   * ids at once and its own key would be the id set, which no single-project
   * gate can hit; seeding the per-id entries from here would then have to
   * decide what a missing row means, and get it wrong for a project the list
   * was filtered out of.
   */
  async capabilityRowsForProjects(
    projectIds: number[],
  ): Promise<Map<number, ProjectCapability[]>> {
    const byProject = new Map<number, ProjectCapability[]>();
    if (projectIds.length === 0) {
      return byProject;
    }

    const uniqueIds = [...new Set(projectIds)];
    const rows = await this.capabilities.findMany(
      { where: { projectId: { inArray: uniqueIds } } },
      { cache: { ttl: ProjectSecurityService.PROJECT_CACHE_TTL_MS } },
    );

    for (const row of rows) {
      const existing = byProject.get(row.projectId);
      if (existing) {
        existing.push(row);
      } else {
        byProject.set(row.projectId, [row]);
      }
    }
    return byProject;
  }

  /**
   * Refuse unless this project has the capability, and the option inside it.
   *
   * The one gate, reached two ways: as a `capability` option on
   * `$ownsProject`, which is how every HTTP action reaches it, and called by
   * hand in MCP tools.
   *
   * ⚠️ **A 400, never a 404 or a 403.** A route under a disabled capability is
   * a page that does not exist, so the router answers 404; an API call into
   * one is a request the project understands and declines, so it answers 400
   * and says which switch would allow it. Both shapes already existed in this
   * tree; what was missing was writing down which applies where.
   *
   * The wording follows the shape epic #E31 set for epic phases: name the
   * thing, then name the fix. A refusal an agent cannot act on is a refusal it
   * will retry.
   *
   * ⚠️ **Machine writers never reach this.** Sigil ingest, artifact push and
   * quality push are accepted whatever the switches say, because a toggle in
   * the UI must never turn someone's build red. They are exempt by
   * construction rather than by an exception here: none of the three goes
   * through `$ownsProject`, each holds its own credential.
   */
  async assertCapability(
    projectId: number,
    key: CapabilityKey,
    options: { option?: string; action?: string } = {},
  ): Promise<void> {
    const allowed = await this.hasCapabilityOrRefresh(
      projectId,
      key,
      options.option,
    );

    if (allowed) {
      return;
    }

    // The name for a person, the key for whoever turns it on from the CLI or
    // MCP (`lore project capability enable plan --option epics`).
    const capability = this.registry.get(key);
    const what = options.option
      ? `${capability.name} with ${options.option} on (${key}.${options.option})`
      : `${capability.name} (${key})`;
    const prefix = options.action ? `Cannot ${options.action}: ` : "";

    throw new BadRequestError(
      `${prefix}this project does not have ${what}. Turn it on in Settings.`,
    );
  }

  /**
   * Refuse unless this project has at least one of `keys` enabled (#E236).
   */
  async assertAnyCapability(
    projectId: number,
    keys: readonly CapabilityKey[],
    options: { action?: string } = {},
  ): Promise<void> {
    const set = await this.capabilitiesOf(projectId);
    if (keys.some((key) => this.hasCapability(set, key))) {
      return;
    }
    const names = keys
      .map((key) => {
        const cap = this.registry.get(key);
        return `${cap.name} (${key})`;
      })
      .join(" or ");
    const prefix = options.action ? `Cannot ${options.action}: ` : "";
    throw new BadRequestError(
      `${prefix}this project does not have ${names}. Turn it on in Settings.`,
    );
  }

  /**
   * Whether a capability is on. Absence of a row is disabled — there is no
   * `false` state stored anywhere, so this is a presence test and nothing
   * more.
   */
  hasCapability(set: ProjectCapabilitySet, key: CapabilityKey): boolean {
    return set[key] !== undefined;
  }

  /**
   * Whether an option inside a capability is on.
   *
   * False whenever the capability itself is off, which encodes the one rule
   * this epic has about capabilities reading each other: **a capability may
   * read another's state to narrow what it does, never to widen it.** Sigil
   * feedback is the only instance today, and it needs `ship.track` AND
   * `plan.feedback` - Feedback must never silently enable tracking.
   */
  capabilityOption(
    set: ProjectCapabilitySet,
    key: CapabilityKey,
    option: string,
  ): boolean {
    return set[key]?.[option] === true;
  }

  /**
   * Cached single-project lookup by id.
   */
  public async findProjectById(id: number): Promise<Project | undefined> {
    return (
      (await this.projects.findOne(
        { where: { id: { eq: id } } },
        { cache: { ttl: ProjectSecurityService.PROJECT_CACHE_TTL_MS } },
      )) ?? undefined
    );
  }

  /**
   * Map each project id to its backing organization id, omitting projects
   * without one.
   */
  public async organizationIdsByProject(
    projectIds: number[],
  ): Promise<Map<number, string>> {
    if (projectIds.length === 0) return new Map();
    const rows = await this.projects.findMany({
      where: { id: { inArray: projectIds } },
      columns: ["id", "organizationId"],
    });
    return new Map(
      rows.flatMap((row) =>
        row.organizationId ? [[row.id, row.organizationId] as const] : [],
      ),
    );
  }

  /**
   * Batch-read a user's rank key in each given organization (`"member"` when
   * the row's rank column is unset).
   */
  public async memberRanksOf(
    organizationIds: string[],
    userId: string,
  ): Promise<Map<string, string>> {
    if (organizationIds.length === 0) return new Map();
    const rows = await this.members.findMany({
      where: {
        organizationId: { inArray: organizationIds },
        userId: { eq: userId },
      },
    });
    return new Map(
      rows.map((row) => [row.organizationId, row.rank ?? "member"]),
    );
  }
}

export interface ProjectGuard {
  project: Project;
  /**
   * The project's enabled capabilities, when the gate read them.
   *
   * Optional because the membership gate does not pay
   * for the read: most endpoints gate on membership and never ask. The gate
   * that does ask fills it, so a handler behind one need not query again.
   */
  capabilities?: ProjectCapabilitySet;
}

/**
 * A project's enabled capabilities, each mapped to its options with defaults
 * filled in.
 *
 * **A key is present if and only if the capability is on.** There is no
 * `false` entry and no `enabled` field, because "no row" and "a row saying no"
 * would be two places for one answer to live.
 */
export type ProjectCapabilitySet = Partial<
  Record<CapabilityKey, Record<string, boolean>>
>;
