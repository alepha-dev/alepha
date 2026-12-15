import { $context, AlephaError, type Async } from "alepha";
// Type-only on purpose. Authorization may depend on repository shapes without
// creating a runtime module edge from security back to the ORM. Erased at
// compile time, this import does not participate in module initialization.
import type { Repository, StatementOptions } from "alepha/orm";
import { ForbiddenError, NotFoundError } from "alepha/server";

import { currentAuthorityAtom } from "../atoms/currentAuthorityAtom.ts";
import { currentResourceAtom } from "../atoms/currentResourceAtom.ts";
import { ResourceGateMemoProvider } from "../providers/ResourceGateMemoProvider.ts";
import { ResourceGrantsProvider } from "../providers/ResourceGrantsProvider.ts";
import {
  $secure,
  type SecureGuardContext,
  type SecureMiddleware,
  type SecureOptions,
} from "./$secure.ts";

/**
 * Resource-scoped authorization gate.
 *
 * Roles and permissions answer "what kind of user is this?". They cannot
 * answer "does this user own row 42?", so that check ends up inline in every
 * handler - where nothing enforces its presence and a forgotten call is a
 * silent authorization hole.
 *
 * `$owns` loads the row named by a route param, checks the caller against it,
 * and publishes it via `OwnedResourceProvider` so the handler does not
 * re-fetch what the gate already read. An application whose request does not
 * name the row - a single-tenant deployment with exactly one container -
 * computes the id with {@link OwnsOptions.resolve} instead.
 *
 * Three checks, applied in order:
 *
 * 1. **Owner**: `row[owner] === user.id`.
 * 2. **Membership**: when `via` is set, a row in the join entity links the
 *    caller to this resource.
 * 3. **Grant**: when `requires` is set, {@link ResourceGrantsProvider} says
 *    whether the caller holds that permission INSIDE this resource. Its
 *    default answers allow, so an application that never substitutes it
 *    behaves exactly as it did before the option existed.
 *
 * Both are read off the row the param names, unless `through` says ownership
 * lives one hop away - on the project a quest belongs to, say. The resource
 * is still published to `OwnedResourceProvider.get()`; the row the decision
 * was actually made against is published to `authority()`.
 *
 * A privileged identity (`user.ownership === false`) bypasses both, matching
 * the `ownership` semantics `$secure` already applies: an admin whose grant is
 * not narrowed to rows they own. Note this is deliberately strict - an
 * `undefined` ownership does **not** bypass, because `undefined` only means
 * "no permission check ran", not "this caller is privileged".
 *
 * The ownership read here is the answer to THIS gate's permissions (`requires`
 * and `secure.permissions`). A gate that names none is never opened by a
 * permission another gate checked, in the same `use` list, in the action that
 * ran this one or earlier in the same context, and not by a copy of that
 * gate's user either. Name the permission in `requires` to let an
 * unrestricted grant skip the owner check.
 *
 * What does pass a gate with no permission is an identity BUILT with
 * `ownership: false` (a hand-made operator, the system user), however it
 * reaches the gate: `run(..., { user })`, `user: "system"`, a write to
 * `currentUserAtom`. A user a permission check produced is not one, and
 * `storeUserInContext` stores it without the check's unrestricted answer.
 * ⚠️ A decode of such a user through `userAccountInfoSchema`, or
 * `alepha.store.set(currentUserAtom, user)`, which validates, reads the
 * answer into a plain field: that is building an identity by hand.
 *
 * ```typescript
 * class CampaignController {
 *   read = $action({
 *     method: "GET",
 *     path: "/campaigns/:id",
 *     use: [
 *       $secure(),
 *       $owns({
 *         repository: () => this.campaigns,
 *         param: "id",
 *         owner: "createdBy",
 *         cast: Number,
 *         via: {
 *           repository: () => this.characters,
 *           resource: "campaignId",
 *           user: "userId",
 *         },
 *       }),
 *     ],
 *     handler: async () => this.owned.get<Campaign>(),
 *   });
 * }
 * ```
 */
export function $owns(options: OwnsOptions): SecureMiddleware {
  const { alepha } = $context();
  const memo = alepha.inject(ResourceGateMemoProvider);

  // ⚠️ Constructed here, at declaration time, which fixes an ordering rule a
  // module that SUBSTITUTES this provider has to respect: it must be
  // registered before the classes whose gates use it.
  // `alepha/api/organizations` does that, and getting the order wrong throws
  // `TooLateSubstitutionError` at boot, naming both classes.
  //
  // Loud is the right failure. Resolving it per request instead would throw
  // `ContainerLockedError` on a container that never constructed it, and
  // deferring the substitution with `optional: true` would SKIP it silently -
  // which means every `requires` in the application allows, and nothing says
  // so. That is why `ResourceGrantsProvider` is deliberately absent from
  // `AlephaSecurity.services`: constructing it at module registration would
  // make every substitution too late by definition.
  const grants = alepha.inject(ResourceGrantsProvider);

  if (options.owner === undefined && !options.via) {
    throw new AlephaError(
      "$owns: a gate with neither `owner` nor `via` allows every authenticated caller. " +
        "Name the owner column, the membership join, or both.",
    );
  }

  // Exactly one source for the resource id, decided at declaration time for
  // the same reason as the check above: a gate that is wrong is wrong at
  // boot, not on the request that happens to exercise it.
  if (options.param === undefined && !options.resolve) {
    throw new AlephaError(
      "$owns: a gate needs a resource id. Name a request key with `param`, " +
        "or compute one with `resolve` when the request does not carry it.",
    );
  }

  if (options.param !== undefined && options.resolve) {
    throw new AlephaError(
      "$owns: `param` and `resolve` both name the resource id. Keep one.",
    );
  }

  // `from` reads a request source and `cast` coerces what was read; with
  // `resolve` there is nothing read. Refusing beats ignoring: a gate carrying
  // `from: "body"` beside a resolver reads as if the body still decided.
  if (options.resolve && (options.from || options.cast)) {
    throw new AlephaError(
      "$owns: `from` and `cast` describe reading the id off the request, which " +
        "`resolve` replaces. Drop them, or return the coerced id from `resolve`.",
    );
  }

  const requires = options.requires
    ? Array.isArray(options.requires)
      ? options.requires
      : [options.requires]
    : [];

  return $secure({
    ...options.secure,
    ...(options.privileged === undefined
      ? {}
      : { privileged: options.privileged }),
    // One string, checked twice. Folding it in here is what runs the
    // APPLICATION-scope check exactly as a separate `$secure({ permissions })`
    // beside this gate would have, and it is also what puts the permission in
    // the middleware's `[OPTIONS]` - where `ServerLinksProvider` reads it and
    // publishes it to the client's action registry. A `requires` that stopped
    // short of `secure.permissions` would break that chain silently, and every
    // write control the client hides on a permission would stay visible.
    permissions: requires.length
      ? [...(options.secure?.permissions ?? []), ...requires]
      : options.secure?.permissions,
    guard: async (ctx) => {
      const raw = options.resolve
        ? await readResolved(options.resolve, ctx)
        : readParam(options, ctx);

      const repository = options.repository();
      const id = options.cast ? options.cast(raw) : raw;

      // `findById` resolves the entity's OWN primary-key column (and coerces
      // the raw param to its declared type). Hardcoding `{ id: { eq } }` here
      // crashed with "Column 'id' not found" on every entity whose key is
      // named anything else: at runtime only, since the where was cast away.
      const readAuthority = (repo: Repository<any>, key: string | number) =>
        memo.resolve(`row:${repo.tableName}:${key}`, () =>
          repo.findById(key, options.cache ? { cache: options.cache } : {}),
        );

      // Memoized only when this read IS the authority read. With a hop it is
      // the row the handler is about to work on, and a handler must see what
      // its own gate read rather than a copy a sibling action took first.
      const row = options.through
        ? await repository.findById(id)
        : await readAuthority(repository, id);

      if (!row) {
        throw new NotFoundError(`${repository.tableName} '${raw}' not found`);
      }

      // Published before the access decision so the handler reads identically
      // on the owner, member, and privileged paths.
      alepha.store.set(currentResourceAtom, row as Record<string, unknown>);

      // The row the decision is made against. Without `through` it is the row
      // the param names; with it, the row that row belongs to.
      let authority = row as Record<string, unknown>;
      let authorityId = id;

      if (options.through) {
        const hops = Array.isArray(options.through)
          ? options.through
          : [options.through];

        for (const [index, hop] of hops.entries()) {
          // A foreign key is a scalar by definition; the cast states that
          // rather than letting `unknown` leak into the query and the message.
          const foreignKey = authority[hop.column] as
            | string
            | number
            | null
            | undefined;

          // A null FK DENIES. Falling through to the checks below would
          // compare `undefined` against the caller's id and then query the
          // join entity for `projectId = null`, so an orphan row would be
          // refused only by accident - and a `via`-less gate whose `owner`
          // column is also empty would allow. An orphan must never become
          // world-readable.
          if (foreignKey === undefined || foreignKey === null) {
            throw new ForbiddenError(
              options.message ?? "Not a member of this resource",
            );
          }

          const hopRepository = hop.repository();

          // Only the LAST hop lands on the row the decision is made against,
          // so only that read is memoized and cached. An intermediate row is
          // a stepping stone: it varies per request entry, so a memo buys
          // little, and a `cache` window meant for a configuration row has no
          // business being applied to whatever sits in between.
          const isAuthority = index === hops.length - 1;
          const found = isAuthority
            ? await readAuthority(hopRepository, foreignKey)
            : await hopRepository.findById(foreignKey);

          if (!found) {
            throw new NotFoundError(
              `${hopRepository.tableName} '${foreignKey}' not found`,
            );
          }

          authority = found as Record<string, unknown>;
          authorityId = foreignKey;
        }
      }

      alepha.store.set(currentAuthorityAtom, authority);

      // `$secure` above already refused a role's unrestricted answer as a
      // privilege when `privileged` says identities only.
      const user = ctx.user;

      if (user.ownership === false) {
        return true;
      }

      const isOwner =
        options.owner !== undefined && authority[options.owner] === ctx.user.id;

      const via = options.via;

      // Read the membership row when the decision needs it, and once per
      // request either way.
      //
      // ⚠️ An owner reads it too whenever `requires` is set. The owner check
      // above short-circuits before the join, which is exactly why the owner
      // of a resource costs one read fewer than a plain member does - and a
      // permission set lives ON that join row, so a gate that named one and
      // then skipped the read would hand an owner an empty grant. The cost is
      // real and is the creator's alone.
      const readMembership = async () => {
        if (!via) {
          return undefined;
        }

        const link = via.repository();
        const membershipResourceId = via.key
          ? (authority[via.key] as string | number | null | undefined)
          : authorityId;

        // A container may keep its organization reference nullable for
        // migration safety. Missing the backfill must deny, never turn the
        // container into a resource whose membership lookup is skipped.
        if (
          membershipResourceId === undefined ||
          membershipResourceId === null
        ) {
          throw new ForbiddenError(
            options.message ?? "Not a member of this resource",
          );
        }

        // The grants provider starts what it reads off the resource alone
        // (a rank table, say) now, beside this read rather than after it:
        // one trip fewer whenever its cache is cold.
        if (requires.length) {
          grants.prepare({
            user: ctx.user,
            authority,
            resourceId: membershipResourceId as string | number,
          });
        }

        // The key is built by `ResourceGateMemoProvider` rather than written
        // here, so an imperative read of the same membership row lands on the
        // same entry. See that method for why the columns are in the key.
        return (await memo.resolve(
          ResourceGateMemoProvider.membershipKey({
            table: link.tableName,
            resourceColumn: via.resource,
            resourceId: membershipResourceId,
            userColumn: via.user,
            userId: ctx.user.id,
          }),
          () =>
            link.findOne({
              where: {
                [via.resource]: { eq: membershipResourceId },
                [via.user]: { eq: ctx.user.id },
              },
            }),
        )) as Record<string, unknown> | undefined;
      };

      let membership: Record<string, unknown> | undefined;

      if (!isOwner || requires.length) {
        membership = await readMembership();
      }

      if (!isOwner) {
        if (!via) {
          throw new ForbiddenError(
            options.message ?? "Not the owner of this resource",
          );
        }

        if (!membership) {
          throw new ForbiddenError(
            options.message ?? "Not a member of this resource",
          );
        }
      }

      // The second layer, and the only one that can narrow. Skipped entirely
      // when the call site named no permission, so an application that never
      // adopts this pays nothing for it.
      if (requires.length) {
        const decision = await grants.check({
          user,
          authority,
          membership,
          requires,
        });

        if (!decision.allowed) {
          // The provider's message when it wrote one: it is the only party
          // that knows which conjunct failed. `options.message` otherwise,
          // so a gate that already says what this resource is keeps saying it.
          throw new ForbiddenError(
            decision.message ??
              options.message ??
              `Permission '${requires.join("', '")}' required in this resource`,
          );
        }
      }

      return true;
    },
  });
}

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Read the resource id off the request, for a gate that named a `param`.
 *
 * An absent value is a DECLARATION error rather than a denial: the gate names
 * a key the handler does not carry, which no caller can fix.
 */
function readParam(
  options: OwnsOptions,
  ctx: SecureGuardContext,
): string | number {
  const from = options.from ?? "params";
  const param = options.param!;

  // `Record<string, unknown>`, not the declared `Record<string, string>`:
  // the guard runs after `validateRequest`, so a `z.integer()` param has
  // already been decoded to a number. Reading it as a string here was
  // only ever true of undeclared params.
  const source: Record<string, unknown> | undefined =
    from === "params"
      ? ctx.params
      : from === "query"
        ? ctx.query
        : (ctx.body as Record<string, unknown> | undefined);

  const value = source?.[param];

  // `null` counts as absent: it names no row, so gating on it would query
  // for `id = null` and then 404 with a message about a missing row
  // rather than a missing declaration.
  if (value === undefined || value === null) {
    throw new AlephaError(
      // Naming the source it actually searched, so a `from: "body"` typo
      // does not report a path problem the reader then goes looking for.
      `$owns: '${param}' is not present in the ${from} of this handler. ` +
        (from === "params"
          ? `Declare it in the path (e.g. "/things/:${param}").`
          : `Declare it in the ${from} schema, or correct \`from\`.`),
    );
  }

  // An id is a scalar. Request validation has already run by the time a
  // guard does, so a declared field cannot be anything else - but an
  // UNDECLARED one is whatever the caller sent, and `from: "body"` is the
  // source where that matters. Refusing here keeps an object out of the
  // query builder rather than finding out what it does with one.
  if (typeof value !== "string" && typeof value !== "number") {
    throw new AlephaError(
      `$owns: '${param}' in the ${from} of this handler is a ${typeof value}, not an id. ` +
        "Declare it in the schema so it is validated before the gate runs.",
    );
  }

  return value;
}

/**
 * Call the gate's own resolver, for a gate the request cannot address.
 *
 * Nothing back is a wiring error - the deployment has no container row yet,
 * or the resolver reads a column nobody filled - and it throws rather than
 * denying. An orphan pointer must not read as "you are not allowed".
 */
async function readResolved(
  resolve: NonNullable<OwnsOptions["resolve"]>,
  ctx: SecureGuardContext,
): Promise<string | number> {
  const resolved = await resolve(ctx);

  if (resolved === undefined || resolved === null) {
    throw new AlephaError(
      "$owns: `resolve` returned no resource id. A gate that cannot name its " +
        "resource is misconfigured, and that is not the same answer as a denial.",
    );
  }

  return resolved;
}

// ---------------------------------------------------------------------------------------------------------------------

export interface OwnsOptions {
  /**
   * Which unrestricted callers skip the owner, membership and grant checks.
   *
   * - `"any"` (the default): every caller whose `ownership` is `false`, the
   *   answer a role holding `*` gets, as well as an identity built that way.
   * - `"identity"`: only an identity BUILT with `ownership: false`, such as
   *   the system user or `run(..., { user })` with a hand-made operator. A
   *   role's unrestricted grant does not open the gate: an administrator who
   *   is not the owner nor a member is refused like any other caller, and a
   *   member's grants are checked even when their role holds `*`.
   *
   * For an application where an administrator of the whole deployment must
   * not read inside a tenant's resources without joining them.
   */
  privileged?: SecureOptions["privileged"];

  /**
   * Repository the guarded resource is loaded from, as a thunk.
   *
   * A thunk rather than the repository itself because `$owns()` is evaluated
   * during class-field initialization, where a sibling `$repository()` field
   * declared *after* this one does not exist yet. Deferring the lookup to
   * request time makes field order irrelevant.
   *
   * ```ts
   * repository: () => this.campaigns
   * ```
   */
  repository: () => Repository<any>;

  /**
   * Key holding the resource id, in whichever source {@link OwnsOptions.from}
   * names. A route param by default.
   *
   * Optional only because {@link OwnsOptions.resolve} is the alternative:
   * exactly one of the two must be given, and naming both is refused at
   * declaration time.
   */
  param?: string;

  /**
   * Compute the resource id instead of reading it off the request.
   *
   * Every application whose resources are addressed in the URL names a
   * {@link OwnsOptions.param} and is done. An application with **one** of
   * something cannot: a single-tenant deployment has exactly one container
   * row, no route names it, and so the gate would throw on every request for
   * a param that is correctly absent.
   *
   * ```ts
   * $ownsOrganization({
   *   repository: () => this.workspaces,
   *   key: "organizationId",
   *   resolve: () => this.workspaces.getOne({}).then((it) => it.id),
   *   requires: "staff:planning:delete",
   * })
   * ```
   *
   * Mutually exclusive with `param`, and with {@link OwnsOptions.from} and
   * {@link OwnsOptions.cast}, which describe reading a request value: return
   * the id already coerced. All three combinations are refused when the gate
   * is declared rather than when it is first exercised.
   *
   * Returning nothing throws rather than denying. A resolver that finds no
   * row is a wiring error, and "this deployment has no workspace row" must not
   * reach the caller as "you are not allowed".
   *
   * It receives the guard's own context, so it is strictly more general than
   * a constant. A resolver that reads the request is no more
   * caller-controlled than `from: "body"` already is: it is still just an id
   * handed to `findById`, and the gate below is what decides access.
   */
  resolve?: (ctx: SecureGuardContext) => Async<string | number>;

  /**
   * Where to read {@link OwnsOptions.param} from.
   *
   * Defaults to `"params"`. An endpoint that takes its project id in the
   * query string or the request body could not be gated declaratively at all
   * before this existed, because the guard read `ctx.params` and nothing else.
   *
   * ```ts
   * $owns({ repository: () => this.projects, param: "projectId", from: "query", owner: "createdBy" })
   * ```
   *
   * A body value is caller-controlled in a way a path segment is not. That
   * widens nothing: it is still just an id handed to `findById`, and the gate
   * below is what decides access - a caller naming somebody else's project
   * gets a 403 for it.
   *
   * Meaningless with {@link OwnsOptions.resolve}, which reads no request
   * source, and refused alongside it rather than ignored.
   */
  from?: "params" | "query" | "body";

  /**
   * The second hop: say that ownership is not held by the row the param
   * names, but by a row it belongs to.
   *
   * Without it, `owner` and `via` are read off the row `repository` loaded -
   * which only works when the param names the thing being shared. When the
   * param names a quest and membership lives on its project, there is no join
   * to make and the rule cannot be expressed at all.
   *
   * ```ts
   * $owns({
   *   repository: () => this.quests,   // the row the param names
   *   param: "id",
   *   through: { column: "projectId", repository: () => this.projects },
   *   owner: "createdBy",              // read off the PROJECT
   *   via: { repository: () => this.members, resource: "projectId", user: "userId" },
   * })
   * ```
   *
   * `owner` and `via` keep their meaning; they simply apply to the row this
   * lands on. `via.resource` is matched against the foreign key's value, not
   * against the param.
   *
   * A null or absent foreign key **denies** at every hop: an orphan row must
   * not become world-readable. A missing row along the way is a
   * `NotFoundError`, like a missing resource.
   *
   * Pass an array to chain, when the resource does not carry the foreign key
   * itself. Lore's quest comments are the case that made this necessary: a
   * comment references a quest, and only the quest references the project.
   *
   * ```ts
   * through: [
   *   { column: "questId", repository: () => this.quests },
   *   { column: "projectId", repository: () => this.projects },
   * ]
   * ```
   *
   * Keep chains short and obvious. Each link is a query, and a rule that
   * needs four of them is usually a missing column rather than a missing
   * feature.
   */
  through?: OwnsHop | OwnsHop[];

  /**
   * Column holding the owner's user id, on the row the decision is made
   * against - the resource itself, or the row `through` lands on.
   *
   * Optional, so a **via-only** gate is expressible: membership is then the
   * whole answer, and an application that has stopped treating "who created
   * the row" as an authorization input has nothing to name here. That
   * application will typically have moved the distinction onto the join row
   * instead, where {@link requires} can read it.
   *
   * ⚠️ A gate with neither `owner` nor `via` allows every authenticated
   * caller, so it is refused at declaration time rather than at request time.
   */
  owner?: string;

  /**
   * Permission(s) the caller must hold **inside this resource**, on top of
   * being its owner or one of its members.
   *
   * One string, checked twice. It is folded into
   * {@link OwnsOptions.secure}`.permissions`, so the application-scope check
   * runs exactly as a separate `$secure({ permissions })` beside this gate
   * would have; it is then handed to {@link ResourceGrantsProvider} for the
   * resource-scope check. No call site can therefore name one permission at
   * one layer and a different one at the other.
   *
   * ```ts
   * $ownsProject({ param: "projectId", requires: "release:manage" })
   * ```
   *
   * A list is an AND. With no {@link ResourceGrantsProvider} substituted the
   * second layer allows unconditionally, which is what makes this option safe
   * to adopt one call site at a time.
   */
  requires?: string | string[];

  /**
   * Membership fallback: a join entity linking users to the row the decision
   * is made against. Omit for owner-only resources.
   */
  via?: {
    /**
     * The join repository, as a thunk: same reasoning as `repository`.
     */
    repository: () => Repository<any>;

    /**
     * Column on the join entity referencing the resource id.
     */
    resource: string;

    /**
     * Column on the join entity referencing the user id.
     */
    user: string;

    /**
     * Column on the authority row whose value identifies the membership
     * scope. Defaults to the authority row's own primary key.
     *
     * Use this when the authority is a container, such as a project carrying
     * `organizationId`, while membership belongs to the organization. A null
     * or absent value denies with the gate's membership message.
     */
    key?: string;
  };

  /**
   * Coerce the raw value before querying.
   *
   * Rarely needed, and less so than the `string` in its old signature
   * suggested: the guard runs after request validation, so a declared
   * `z.integer()` param arrives already decoded to a number, and `findById`
   * coerces whatever is left to the primary key's declared type. Reach for it
   * when the value needs a transformation the schema cannot express (decoding
   * a slug, say).
   *
   * The `via` membership lookup receives the same coerced value.
   *
   * Returns an id, so `string | number` and not `unknown`: `findById` takes
   * one, and the old signature only got away with `unknown` by casting it
   * back at the call site.
   *
   * Meaningless with {@link OwnsOptions.resolve}, which coerces nothing it
   * did not compute itself, and refused alongside it rather than ignored.
   */
  cast?: (raw: unknown) => string | number;

  /**
   * Cache window for the **authority read** - the row the gate decides
   * against, which is the resource itself when there is no `through`.
   *
   * Passed straight to `Repository.findById`, so a write through that
   * repository invalidates it. Distinct from, and layered under, the
   * request-scoped memo: the memo is deterministic (every gate in one request
   * shares one query, warm isolate or cold), this is opportunistic across
   * requests.
   *
   * Deliberately absent from the membership read, which stays uncached: a
   * membership row IS the grant, so caching it caches an authorization
   * decision and revocation stops taking effect on the next request.
   *
   * ```ts
   * cache: { ttl: 30_000 }
   * ```
   */
  cache?: StatementOptions["cache"];

  /**
   * Message used for both the owner and the membership denial. Keep it
   * identical for both on purpose: a different message per branch tells an
   * attacker whether the resource exists and who owns it.
   */
  message?: string;

  /**
   * Additional `$secure` checks layered on top - roles, permissions, issuers.
   */
  secure?: Omit<SecureOptions, "guard">;
}

// ---------------------------------------------------------------------------------------------------------------------

/**
 * One link in a {@link OwnsOptions.through} chain: which column on the row in
 * hand holds the next row's id, and where to load it from.
 */
export interface OwnsHop {
  /**
   * Column on the current row holding the next row's id.
   */
  column: string;

  /**
   * Repository the next row is loaded from, as a thunk - same reasoning as
   * {@link OwnsOptions.repository}.
   */
  repository: () => Repository<any>;
}
