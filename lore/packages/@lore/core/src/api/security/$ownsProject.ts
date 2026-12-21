import {
  $context,
  createMiddleware,
  type Middleware,
  type MiddlewareMetadata,
} from "alepha";
import { $ownsOrganization } from "alepha/api/organizations";
import { OPTIONS } from "alepha/internal";
import type { Repository } from "alepha/orm";
import {
  currentAuthorityAtom,
  type OwnsHop,
  type OwnsOptions,
  type SecureMiddleware,
} from "alepha/security";

import type { CapabilityKey } from "../schemas/capabilityKeySchema.ts";
import { McpProjectScope } from "../services/McpProjectScope.ts";
import { ProjectArchiveGuard } from "../services/ProjectArchiveGuard.ts";
import { ProjectSecurityService } from "../services/ProjectSecurityService.ts";

/**
 * Lore's project gate: the one authorization rule this application has,
 * stated once.
 *
 * Every project-scoped endpoint asks the same question - is the caller the
 * project's creator, or a member of it - and answers it in one of two shapes:
 * the route names the project, or the route names a row that belongs to one.
 * `$owns` can express both, but only by repeating a six-line options object
 * at each of the sixty-odd call sites, which is how the rule itself would
 * come to be stated sixty times.
 *
 * `owner: "createdBy"`, the `via` join onto `members`, both denial messages
 * and the cache window are constants of this application rather than of these
 * endpoints, so they live here. A call site states only what varies:
 *
 * ```typescript
 * $ownsProject({ param: "projectId", requires: "quest:read" })
 * $ownsProject({ repository: () => this.epics, param: "id", requires: "epic:write" })
 * $ownsProject({ repository: () => this.releases, param: "id", requires: "release:manage" })
 * $ownsProject({ param: "projectId", from: "query", requires: "quest:read" })
 * ```
 *
 * ## ⚠️ `requires` replaces the `$secure` beside it, and `owner: true`
 *
 * `requires` is one string checked twice: `$owns` folds it into
 * `secure.permissions`, so the application-scope check runs exactly as the
 * separate `$secure({ permissions })` did and the permission still reaches
 * the middleware's `[OPTIONS]` for the client's action registry, and it is
 * then handed to the rank check for the project scope. Stating it twice, in
 * two mechanisms, is how a page and an endpoint come to disagree about who
 * may do something - which is the failure this file's whole existence is
 * about.
 *
 * `owner: true` was a two-value rank system hard-coded across the app, and it
 * is **gone**. Every gate is the membership join; what varies is the
 * permission. "Only the owner" is expressed by naming a permission on Lore's
 * never-grantable list, so the refusal says which act was refused rather than
 * merely that the caller is not somebody special.
 *
 * ## Why this is a const and not a method on a class
 *
 * `apps/lore/AGENTS.md` says never to write code outside a class, so that
 * everything stays substitutable through DI. This is the documented
 * exception, for a concrete reason rather than convenience: an in-class
 * `ProjectGates.member(...)` would be reached as
 * `use: [this.gates.member(...)]`, which forces `gates = $inject(...)` to be
 * declared **above every action in the file**. That is precisely the
 * field-ordering trap `$owns`'s repository thunk exists to avoid. A
 * module-level const carries no ordering constraint.
 *
 * ## ⚠️ The gate is the READ HALF of the handler's check-then-write
 *
 * The row it loads is the row the handler then inspects and writes, outside
 * any transaction. A handler that writes the row back does it with `save()`,
 * so the entity's `db.version()` turns a write landing in between into a 409
 * (`quests`, `folios`), or puts its precondition in the write's WHERE.
 *
 * ## Framework, or here
 *
 * The hop, the source selector and the request memo are generic and live in
 * `$owns`. The convention that a foreign key called `projectId` points at a
 * `projects` table whose creator column is `createdBy` is Lore's, and the
 * framework must not guess it. A second Alepha app writes its own version of
 * this file.
 */
export const $ownsProject = (options: OwnsProjectOptions): SecureMiddleware => {
  const { alepha } = $context();
  const security = alepha.inject(ProjectSecurityService);

  const gate = $ownsOrganization({
    param: options.param,
    from: options.from,
    secure: options.secure,
    requires: options.requires,
    cache: options.cache ?? {
      ttl: ProjectSecurityService.PROJECT_CACHE_TTL_MS,
    },
    message: "Not a member of this project",

    // An instance admin is checked like anybody else (#Q4538): their role's
    // `*` grant does not open a project they are not a member of. Only an
    // identity built unrestricted, the system user, still passes.
    privileged: "identity",

    // The same window `assertMember` used, kept so the port is not a latency
    // regression: that call read the project row through the ORM's keyed
    // cache, and `$owns` on its own does not.
    repository: options.repository ?? (() => security.projects),

    ...(options.repository
      ? {
          through: [
            // Whatever the caller has to walk through first, then the last
            // link onto `projects` - which is the one constant here.
            ...(options.hops ?? []),
            {
              column: options.column ?? "projectId",
              repository: () => security.projects,
            },
          ],
        }
      : {}),

    // ⚠️ No `owner:` column. `projects.createdBy` records who created the row
    // and is not an authorization input any more: after #Q1927's backfill
    // every creator holds a membership row whose `rank` is `owner`, so the
    // join answers what the column used to.
    //
    // That also retires `owner: true`. "Only the owner" is now a permission on
    // Lore's never-grantable list (`project:delete`): no rank can be given
    // it, so only the `owner` built-in's `*` grants it, and the gate says
    // which act it is rather than merely that the caller must be somebody
    // special.
    key: "organizationId",
  });

  // Reports the project the gate passed on, for `mcp_calls` (#Q3012).
  const withScope = createMiddleware({
    name: "$ownsProject.scope",
    options: {},
    handler: ({ alepha: container, next }) => {
      return (async (...args: any[]) => {
        const authority = container.store.get(currentAuthorityAtom) as
          | { id?: number; archivedAt?: string | null }
          | undefined;
        if (typeof authority?.id === "number") {
          container.inject(McpProjectScope).resolved(authority.id);
        }
        // An archived project is read-only (#Q4051): a write is refused
        // here, for every caller, unless the gate says otherwise.
        if (
          authority?.archivedAt &&
          options.whenArchived !== "allow" &&
          container
            .inject(ProjectArchiveGuard)
            .refusesWrite(args[0]?.method, options.requires)
        ) {
          container.inject(ProjectArchiveGuard).assertWritable(authority);
        }
        return next(...args);
      }) as any;
    },
  });

  if (!options.capability) {
    const scoped = ((handler: any) =>
      gate(withScope(handler))) as never as Middleware;
    scoped[OPTIONS] = projectGateOptions(gate[OPTIONS]);
    return scoped as SecureMiddleware;
  }

  const capability = options.capability;
  const required = Array.isArray(capability)
    ? { anyOf: capability }
    : typeof capability === "string"
      ? { key: capability }
      : capability;

  // Runs AFTER the ownership gate, and the order is the whole point: a
  // stranger must learn that they are not a member, never which capabilities
  // somebody else's project has. Composing rather than returning two
  // middlewares keeps this one option bag - Ranks adds `requires:` to the same
  // one, and a page and an endpoint disagreeing about which gates apply is how
  // a leak survives a green test.
  const withCapability = createMiddleware({
    name: "$ownsProject.capability",
    options: required,
    handler: ({ alepha: container, next }) => {
      return (async (...args: any[]) => {
        // The project row `$owns` just read and published. Taking the id from
        // here rather than from a param is what makes this work identically on
        // the direct branch and on every hop: with a hop the param names a
        // quest or a folio, and only the authority row is the project.
        const authority = container.store.get(currentAuthorityAtom) as
          | { id?: number }
          | undefined;

        if (typeof authority?.id === "number") {
          const sec = container.inject(ProjectSecurityService);
          if ("anyOf" in required) {
            await sec.assertAnyCapability(authority.id, required.anyOf);
          } else {
            await sec.assertCapability(authority.id, required.key, {
              option: required.option,
              action: required.action,
            });
          }
        }

        return next(...args);
      }) as any;
    },
  });

  // Applied so the ownership gate wraps the capability check: `use:` composes
  // outermost-first, so `gate(withCapability(handler))` runs membership, then
  // this, then the handler.
  const composed = ((handler: any) =>
    gate(withScope(withCapability(handler)))) as never as Middleware;
  composed[OPTIONS] = projectGateOptions(gate[OPTIONS]);
  return composed as SecureMiddleware;
};

/**
 * The gate's metadata, marked as resolving its project (#Q5852): what
 * `RunKeyService` reads to admit a run key on a route. Part of this file's
 * documented exception, for the reason the gate itself is.
 */
const projectGateOptions = (
  options: MiddlewareMetadata | undefined,
): MiddlewareMetadata | undefined =>
  options && {
    ...options,
    meta: { ...options.meta, [McpProjectScope.PROJECT_GATE]: "gate" },
  };

// ---------------------------------------------------------------------------------------------------------------------

export interface OwnsProjectOptions extends Pick<
  OwnsOptions,
  "param" | "from" | "cache" | "secure" | "requires"
> {
  /**
   * Repository the route param's row is loaded from, when the param names
   * something other than the project itself - a quest, a folio, an epic.
   *
   * Omit it when the param names the project. A thunk for the same reason
   * `$owns` takes one: this is evaluated during class-field initialization,
   * where a `$repository()` declared further down the class does not exist
   * yet.
   */
  repository?: () => Repository<any>;

  /**
   * Rows to walk through before reaching one that carries the project id.
   *
   * Almost never needed: a Lore entity carries `projectId` itself. Quest
   * comments are the exception - a comment references a quest, and only the
   * quest references the project, so gating one by its own id takes two hops:
   *
   * ```typescript
   * $ownsProject({
   *   repository: () => this.comments,
   *   param: "id",
   *   hops: [{ column: "questId", repository: () => this.quests }],
   * })
   * ```
   *
   * The final link onto `projects` is appended for you, so this lists only
   * what comes before it.
   *
   * Ignored without {@link OwnsProjectOptions.repository}.
   */
  hops?: OwnsHop[];

  /**
   * Column holding the project id, on the last row the walk reaches.
   * Defaults to `projectId`, which is what every Lore entity calls it.
   *
   * Ignored without {@link OwnsProjectOptions.repository}.
   */
  column?: string;

  /**
   * Refuse unless the project has this capability, checked AFTER membership.
   *
   * ```typescript
   * $ownsProject({ param: "projectId", capability: "plan" })
   * $ownsProject({ param: "projectId", capability: { key: "plan", option: "epics" } })
   * ```
   *
   * On the same option bag as everything else here, deliberately: Ranks adds
   * `requires:` beside it, and one middleware carrying both is what stops a
   * page and an endpoint disagreeing about which gates apply.
   *
   * ⚠️ **Writes only.** Reads of existing data stay open, because disabling a
   * capability hides it and never deletes anything: a project that turns Work
   * back on has to find every quest where it left them, and a read refused
   * halfway is how a UI ends up showing an error where it meant to show
   * nothing.
   */
  capability?: CapabilityKey | RequiredCapability | CapabilityKey[];

  /**
   * `"allow"`: a write this gate admits on an archived project (#Q4051).
   * Only archiving, unarchiving and deleting take it; everything else is
   * refused there.
   */
  whenArchived?: "allow";
}

export interface RequiredCapability {
  key: CapabilityKey;
  /**
   * An option inside the capability. Both must be on.
   */
  option?: string;
  /**
   * What the caller was trying to do, for the refusal: `create a quest`
   * becomes `Cannot create a quest: this project does not have ...`.
   */
  action?: string;
}
