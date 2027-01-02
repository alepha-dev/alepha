import { accounts, hosts, machines, projects, users } from "@lore/core/schemas";
import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

import { personaModeSchema } from "../schemas/personaModeSchema.ts";
import { sigils } from "./sigils.ts";
import { stackEnvironments } from "./stackEnvironments.ts";

/**
 * One deployed copy of an app: `acme` in `east-production`, `lore` in
 * `production`.
 *
 * ## ⚠️ There is no `apps` table, deliberately
 *
 * A reader who finds `app_instances` with no `apps` beside it will go looking
 * for the missing parent. There is none, and adding one is the design this
 * epic spent four rounds removing (folio #1185):
 *
 * - **You cannot create an app on its own.** An `acme` row with no instance
 *   shows nothing and does nothing, and every creation flow drawn for it
 *   secretly created an instance too. That is the signal it was never an
 *   entity.
 * - **Nothing wants app-level storage.** Artifacts are keyed by a plain `app`
 *   string with a deliberate non-FK ("a project that ships a build for an app
 *   it never enrolled is a normal state"); the changelog and the areas
 *   attachment left the epic entirely (#1776, #1777, shelved).
 * - **The table would create pressure to FK `artifacts.app`**, which that
 *   entity explicitly argues against.
 *
 * "The app" is `GROUP BY app`, and this codebase already has the pattern:
 * `quests.area` is a string with `areas` as a metadata table kept in sync by
 * `AreaService.ensureArea`. If app-level metadata ever appears, add a metadata
 * table keyed `(projectId, app)` following `areas`, **not** a parent with a
 * foreign key.
 *
 * The one real cost is that a typo silently creates a second app: `acme` and
 * `acem` are two apps and nothing complains. The create dialog offers the
 * existing names as a combobox (#1772), which is the whole mitigation.
 *
 * ## Capabilities are unlocks, not configuration
 *
 * Both credentials are nullable, and each one turns a set of tabs on:
 *
 * | column | unlocks |
 * |---|---|
 * | nothing | Overview, Artifacts, Settings |
 * | {@link sigilId} | Analytics, Vitals, Errors |
 * | {@link hostId} | a host on Settings, and Deploy when epic #1 lands |
 *
 * ⚠️ **The host is per instance, never per app.** That is why one app can
 * have two instances on two host types, which is the case the level exists
 * for. #1810 designed `environments (projectId, name, hostId)` at project
 * grain and was retired for exactly this: `docs` deploys to Cloudflare and
 * `bay` runs on the OVH VPS, and both are `production`, so one row with one
 * host cannot serve both.
 *
 * ## ⚠️ There is no runtime or provider column, and there must not be
 *
 * `artifacts.runtime` (`node | bun | workerd | static`, with `docker` coming)
 * is what a build targets. `hosts.type` (`bay | cloudflare`, more coming) is
 * what a machine is. The provider is already on the host and this row
 * reaches it through {@link hostId}; a column here would duplicate it and
 * give two places to disagree, and one named `runtime` holding `cloudflare`
 * would make the word mean two things in two tables. What a host accepts is
 * a deploy-time mapping owned by epic #1, expressed as data rather than a
 * switch, because both axes are open-ended.
 *
 * ## ⚠️ The column is `env`; the wire says `environment`
 *
 * `hostCommandPayloadSchema` carries `{ app, environment, artifact? }` and
 * Bay reads it as `json:"environment"`. That is wire format v1 (folio #1198,
 * epic #20). The mapping from this column to that key is one line in epic #1's
 * deploy service; renaming the payload is a Bay release.
 */
export const appInstances = $entity({
  name: "app_instances",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    /**
     * The app this copy is of, e.g. `acme`.
     *
     * Free text within `APP_NAME_PATTERN`, normalised (trim, lowercase) then
     * tested by `AppService`, exactly as `SigilController.claimName` does. It
     * is a URL segment, so it has to survive a path unescaped.
     *
     * The column is `max(100)` while the way in is `max(64)`, for the reason
     * `sigils.name` is: a value that fails a column's schema does not read as
     * `undefined`, it throws every query that touches the table. The
     * constraint lives on the way in, where a rejection is a 400.
     */
    app: z.string().min(1).max(100),
    /**
     * Which copy, e.g. `production`, `staging`, `east-production`.
     *
     * **Free text. Nothing parses it**, and nothing may start: there is no
     * `production` boolean, no `tenant` column and no suffix convention. An
     * environment and a tenant are the same kind of thing at this level, both
     * just "which copy", and one name expresses the pair. Every behaviour that
     * looked like it needed a `production` flag is better served by its own
     * per-instance setting, added by the epic that implements it (folio
     * #1185).
     *
     * Same charset and same column/input asymmetry as {@link app}.
     */
    env: z.string().min(1).max(100),
    /**
     * Where this copy lives, as the operator typed it.
     *
     * The override half of the address; the detected half is
     * `sigils.lastSeenHostname`, reached through {@link sigilId}. A full URL rather
     * than a host, because this one is typed and someone pinning an address may
     * want a path on it. Deliberately without a `db.default`, like the columns
     * it was copied from.
     */
    url: z.string().max(2048).optional(),
    /**
     * The hosts a Bay copy answers on, canonical first, as set from Lore
     * (`lore deploy --domain`, the app page). Absent leaves the copy's
     * domains to Bay, which keeps whatever it already serves; present, every
     * deploy to a Bay host sends it and Bay replaces its list (#Q3796). Not
     * read for a Cloudflare host, whose address is `url`.
     */
    domains: z.array(z.string().max(253)).max(20).optional(),
    /**
     * The telemetry credential this copy reports with, when it has one.
     *
     * `set null` rather than cascade: deleting a sigil is revoking a
     * credential, and the deploy target outlives it. The reverse direction
     * (deleting the instance takes its sigil with it) is enforced in
     * `AppService`, the way `ArtifactService` enforces `fileId`, not by a
     * database rule.
     *
     * ⚠️ The foreign key lives HERE and never on `sigils`. That table is the
     * `ON DELETE CASCADE` parent of its analytics tables and of
     * `projectErrors.sigilId`, and adding a column to it is a drizzle rebuild, which
     * on SQLite is the cascade wipe documented in `apps/lore/AGENTS.md`. This table
     * is new, so both its foreign keys are free.
     *
     * ⚠️ `.optional()` goes INSIDE `db.ref(...)`. Outside it, no foreign key is
     * generated at all, silently, and the migration snapshot check cannot catch
     * it.
     */
    sigilId: db.ref(z.uuid().optional(), () => sigils.cols.id, {
      onDelete: "set null",
    }),
    /**
     * Where this copy deploys to, when a host has been chosen.
     *
     * `set null` for the reason `hosts`' own doc gives: deleting a user
     * account cascades to their hosts, and that cascade must not be blockable
     * by other people's projects. `restrict` would fail the account deletion at
     * the database and `cascade` would delete deploy targets.
     *
     * ⚠️ Validated against the LENDING (`host_projects`), never against
     * `hosts` directly - `AppService.setHost` is the one write path and
     * carries the check. Referencing `hosts` straight lets a project point at
     * a host it was never given, which is folio #96's `targetId` hole
     * wearing a foreign key. And the host is never named by the client at
     * deploy time: it resolves server-side from this row.
     */
    hostId: db.ref(z.uuid().optional(), () => hosts.cols.id, {
      onDelete: "set null",
    }),
    /**
     * The machine (TypeScript Bay) this row targets, the successor of
     * `hostId`; set one or the other. Nullable and set null, so the column
     * lands as a plain `ALTER TABLE ADD COLUMN`.
     */
    machineId: db.ref(z.uuid().optional(), () => machines.cols.id, {
      onDelete: "set null",
    }),
    /**
     * What Lore's last deploy provisioned in the host, as JSON.
     *
     * ## ⚠️ Recorded so a teardown deletes what Lore MADE, never what it can name
     *
     * Every name here is derived from `(project, env)` and is therefore
     * reproducible, which makes "recompute the name and delete it" the obvious
     * implementation and the wrong one. A host is LENT: the account holds
     * resources Lore never created, and one of them may legitimately bear the
     * name a copy would compute. `alepha infra down` may delete by name -
     * it runs on your own machine, against your own account, at your own
     * typing - and Lore may not.
     *
     * ⚠️ **Absent means UNKNOWN, never "nothing was provisioned".** Every copy
     * deployed before this column existed has none, and reading absence as an
     * empty host would let a teardown report success having deleted nothing.
     *
     * Written after each successful deploy, so it follows what the build
     * declares: an app that stops using `$storage` stops recording a bucket,
     * and the one it used to have is then no longer Lore's to remove.
     */
    resources: z.string().max(4_096).optional(),
    /**
     * The name this copy's resources carry in its host, e.g.
     * `acme-shop-production`: the Worker, the D1 database, the bucket, the
     * cache namespace and the queue all share it.
     *
     * ## ⚠️ Decided once, before the first deploy, and never recomputed
     *
     * It is `<project>-<app>-<env>` from the project's slug at that moment. A
     * project rename moves the slug, and Cloudflare has no rename, so a name
     * recomputed on every deploy would create an empty database beside the one
     * the copy is using. Stored, a rename moves nothing: the copy keeps
     * `project1-…` and only copies first deployed afterwards take the new slug.
     *
     * ⚠️ **Kept by a destroy**, unlike {@link resources}, which strikes the
     * Worker. A destroy keeps the database and the bucket, and `ensureD1` /
     * `ensureR2` resolve by name, so a copy deployed again reattaches its data
     * only if it comes back under this name.
     *
     * Not an opaque id: it is what an operator reads in the Cloudflare
     * dashboard, in the logs and in the `workers.dev` URL, and `APP_NAME`
     * defaults to it.
     */
    resourceName: z.string().max(100).optional(),
    /**
     * The host this copy last deployed to under {@link resourceName}.
     *
     * ⚠️ `hostId` alone says where the copy will deploy NEXT, not what it
     * runs as there: a copy moved to another host keeps its stored name,
     * and on that host the name may already be another project's instance
     * (a project renamed away from a slug that a new project took). Anything
     * that acts on the running instance by name - the Backups tab's commands
     * and restores - requires this to equal `hostId`.
     *
     * A logical reference, not a `db.ref`: a foreign key here would be a
     * rebuild of `app_instances`, a cascade parent (see `apps/lore/AGENTS.md`).
     */
    resourceHostId: z.uuid().optional(),
    /**
     * Whether this copy's data may be deleted with it.
     *
     * ## ⚠️ Decided at CREATE and never afterwards
     *
     * There is no update path, and that is the whole mechanism rather than a
     * missing feature. A flag that could be flipped later would be flipped on
     * the copy somebody wants to tidy away - which is exactly the copy whose
     * database matters - and the decision would be made at the moment of
     * least patience, about data that already exists.
     *
     * Made at creation, it is a claim about a copy that has nothing in it yet:
     * "this is a preview, a test, a per-branch environment, and when it goes
     * its database goes with it". That claim is cheap to make honestly and
     * cannot be revised once it stops being true.
     *
     * ## What it actually permits
     *
     * `false` (the default, and every copy that predates this column): a
     * destroy removes the Worker, the queue and the cache namespace, and
     * **never** the D1 database or the R2 bucket. `true`: those two go as
     * well.
     *
     * ⚠️ It permits, it does not schedule. Nothing sweeps ephemeral copies, no
     * job expires them, and creating one costs exactly what a normal copy
     * costs. It only says what `destroy` is allowed to take when somebody asks
     * for it.
     */
    ephemeral: db.default(z.boolean(), false),
    /**
     * Who may sign in as this copy's personas (#Q4596): absent reads as
     * `off`. Optional and without a `db.default`, so the column goes in with
     * a plain `ALTER TABLE ... ADD COLUMN` on a table with children.
     *
     * Live once the copy redeploys, on its own about a minute after the
     * change (#Q4603): the key and the mode travel as Lore-managed rows of
     * the copy's secret set, and each deployment records the mode it shipped
     * with (`deployments.personaMode`).
     */
    personaMode: personaModeSchema.optional(),
    /**
     * Set when a mode other than `off` was confirmed on an env named
     * `production`, cleared with the mode. A copy that is not production
     * never needs it.
     */
    personaModeConfirmed: z.boolean().optional(),
    /**
     * A redeploy Lore owes this copy (#Q4603): its environment changed (its
     * persona mode, its protection) and the running build does not carry it
     * yet. Pushed back by every change, so edits within a
     * minute of each other give one redeploy; run by `AppRedeployJobs`.
     */
    redeployDueAt: z.datetime().optional(),
    redeployReason: z.string().max(200).optional(),
    /**
     * Why the last owed redeploy could not be queued (the build the
     * copy runs is no longer stored, for example), shown on the copy's
     * personas and its Settings (#Q4796). Cleared by the next redeploy that
     * queues, and by any deploy of the copy that ends well (#Q6923).
     */
    redeployError: z.string().max(1_000).optional(),
    /**
     * The tag this copy follows (#Q5853), e.g. `latest`: a new build of
     * this app pushed under it owes the copy a deploy of the tag, run by
     * `AppFollowService`. Absent, the default, follows nothing; clearing it
     * is the kill switch, and drops any deploy still owed.
     */
    followTag: z.string().max(100).optional(),
    /**
     * A deploy of {@link followTag} Lore owes this copy: set by a push,
     * claimed once by `AppFollowService.runOne`, and kept while a deploy of
     * the copy is queued or running. Its own column, beside
     * {@link redeployDueAt}, so neither owed deploy cancels the other.
     */
    followDueAt: z.datetime().optional(),
    /**
     * Who pushed the build the owed deploy ships: the member it is deployed
     * as, whose rank must carry `deploy:manage`. A logical reference, never
     * a `db.ref`: this table is a cascade parent.
     */
    followBy: z.uuid().optional(),
    /**
     * Why the last owed deploy of {@link followTag} was not queued (the
     * pusher may not deploy, the tag has no build this copy runs), shown on
     * the copy's Settings. Cleared by the next push of the tag, or when the
     * copy stops following it.
     */
    followError: z.string().max(1_000).optional(),
    createdBy: db.ref(z.uuid().optional(), () => users.cols.id),
    /**
     * The stack environment this copy is a member of, when it is one:
     * `crm-api/staging` in `crm/staging`. A copy belongs to at most one, of
     * its own project and its own env name (`StackService.attachInstance`).
     *
     * A member deploys through its stack: the host comes from the stack
     * environment, not from {@link hostId}.
     *
     * `set null`: deleting a stack environment leaves its apps as ordinary
     * copies, with their deploys, sigils and analytics. Added as one nullable
     * `ADD COLUMN`, never a rebuild of this cascade parent.
     */
    stackEnvironmentId: db.ref(
      z.uuid().optional(),
      () => stackEnvironments.cols.id,
      {
        onDelete: "set null",
      },
    ),
    /**
     * The account this copy deploys to (#Q4959, epic #E206): a Cloudflare
     * account serving `deploy`, in place of a Cloudflare host. Exclusive
     * with {@link hostId}: `AppService.setTarget` sets one and clears the
     * other, checking the account is held by the project and serves
     * `deploy` there; the deploy resolves it server-side from this row, as
     * it resolves a host.
     *
     * `set null`, one nullable `ADD COLUMN` with an inline `REFERENCES`:
     * never a rebuild of this cascade parent.
     */
    accountId: db.ref(z.uuid().optional(), () => accounts.cols.id, {
      onDelete: "set null",
    }),
    /**
     * The account-side twin of {@link resourceHostId}: the account whose
     * Cloudflare holds this copy's Worker, D1 and R2 under its stored
     * names. A repoint from a legacy Cloudflare host to an account of the
     * same Cloudflare account carries it over, so the next deploy finds
     * every resource where it was. A logical reference, like its twin.
     */
    resourceAccountId: z.uuid().optional(),
  }),
  indexes: [
    // The pair IS the row: one `production` copy of `acme` per project.
    { columns: ["projectId", "app", "env"], unique: true },
    // The list, and the `GROUP BY app` behind the create dialog's combobox.
    { columns: ["projectId"] },
    // The sigil's instance, read by ingest-adjacent surfaces and by delete.
    { columns: ["sigilId"] },
    // `HostService.assertUnreferenced` counts through this one.
    { columns: ["hostId"] },
    { columns: ["stackEnvironmentId"] },
    // `AccountUsageRegistry`'s references count through this one.
    { columns: ["accountId"] },
  ],
});

export type AppInstance = Infer<typeof appInstances.schema>;
export type AppInstanceInsert = Infer<typeof appInstances.insertSchema>;
