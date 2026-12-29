import { projects } from "@lore/core/schemas";
import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

import { personaModeSchema } from "../schemas/personaModeSchema.ts";
import { appInstances } from "./appInstances.ts";

/**
 * One run of "put these bytes on this instance".
 *
 * ## ⚠️ It points at the INSTANCE, and cascades from it
 *
 * A deployment says "these bytes are running **here**". With no here it is an
 * orphan nobody can act on: no rollback target, no version list, no host to
 * reach. Epic #30 already drew this line - `app_instances` cascades from
 * `projects`, and the one reference it makes `SET NULL` is `hostId`, because
 * a *lending* can be revoked while the instance survives. An instance being
 * deleted is not that case. An audit trail that outlives its subject belongs
 * in the audit log, not in the table the Deploy tab reads.
 *
 * ⚠️ **This makes `app_instances` a cascade parent**, so
 * `apps/lore/AGENTS.md`'s "Migration safety on SQLite" now applies to every later
 * migration that touches it: a generated `DROP TABLE app_instances` rebuild
 * takes this table with it, silently, on SQLite.
 *
 * ## ⚠️ The `(app, tag, sha256)` snapshot is not redundant
 *
 * `artifactId` is soft - no foreign key, and it may name a row that no longer
 * exists. Pushing `latest` REPLACES the artifact row, so a deployment carrying
 * only the id would start claiming it shipped bytes it never saw, which is the
 * one question content addressing exists to answer. The snapshot is what makes
 * "which version is running here" answerable after the artifact has moved on.
 *
 * ## `versionId` is what makes a fast rollback possible
 *
 * Cloudflare keeps every uploaded Worker version server-side, so pointing at an
 * older `version_id` is a rollback in seconds with no artifact and no upload -
 * working even under `latest`-only retention. ⚠️ Cloudflare-only: a Bay host
 * has no version history, which the epic accepts for v1.
 */
export const deployments = $entity({
  name: "deployments",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    /**
     * The deployed copy these bytes went to.
     */
    instanceId: db.ref(z.uuid(), () => appInstances.cols.id, {
      onDelete: "cascade",
    }),
    /**
     * The artifact this run shipped, when it still exists.
     *
     * ⚠️ Soft on purpose: no foreign key, and never join through it for a
     * fact the snapshot already carries. See the class doc.
     */
    artifactId: z.uuid().optional(),
    /**
     * The snapshot. Written at the moment of the run and never updated.
     */
    app: z.string().min(1).max(100),
    tag: z.string().min(1).max(100),
    sha256: z.string().min(64).max(64),
    /**
     * The commit these bytes were built from, and whether its working tree was
     * dirty, snapshotted with the rest (#E154). Live quests read the quest set
     * of this commit (`commit_quest_sets`), so a rollback or a redeploy of
     * older bytes makes that commit's set current again with nothing
     * recomputed. Copied from the artifact at queue time, or from the target
     * deployment by a fast rollback, since `latest` may have moved since.
     *
     * A copy deployed by its stack (#Q6510) takes it when the machine reports
     * which image it pinned: the commit of the pushed image with that digest.
     *
     * Absent on a run from before this column, or for bytes pushed without a
     * commit: the copy's live set is then UNKNOWN, never empty.
     */
    commitSha: z.string().max(40).optional(),
    dirty: z.boolean().optional(),
    /**
     * `queued` while the job is waiting, `running` from its first side effect,
     * then one terminal value.
     *
     * ⚠️ A run that dies mid-deploy must reach a terminal state rather than
     * stay `running` forever, which is what the job's own failure path is for.
     */
    status: z.enum(["queued", "running", "succeeded", "failed", "cancelled"]),
    /**
     * The Cloudflare version this upload produced, for {@link deployments} to
     * roll back to without touching an artifact.
     */
    versionId: z.string().max(100).optional(),
    /**
     * How many database migrations this run applied (#Q3479): `0` for a run
     * that applied none, or for a build with no database. Absent means
     * UNKNOWN (a run from before this column, a Bay deploy, a run that
     * failed before migrating), never "none": a rollback past an unknown run
     * still asks.
     */
    migrationsApplied: z.integer().min(0).optional(),
    /**
     * The database this run's Worker version is bound to (#Q3509):
     * `d1:<name>` or `hyperdrive:<name>`. Absent for a run from before the
     * column, a Bay deploy, or a build with no database. A fast rollback
     * onto a version bound to another database than the copy's latest is
     * not offered: it would move the copy back onto that database.
     */
    database: z.string().max(200).optional(),
    /**
     * Where it landed, when the adapter is what put the host into effect.
     */
    url: z.string().max(500).optional(),
    /**
     * Why it failed, in the words the operator sees.
     */
    error: z.string().max(2_000).optional(),
    /**
     * The run's log, newest last.
     *
     * ⚠️ **Bounded, and the bound is the point.** A deploy that loops, or an
     * adapter that logs per asset, would otherwise write a row that grows
     * without limit into a database with a 10 GB ceiling and no sweep job for
     * this table. `DeployRegistry.MAX_LOG_LINES` trims the oldest and leaves a
     * line saying it did, so a truncated log never reads as a complete one.
     */
    log: db.default(
      z.array(z.object({ at: z.string(), text: z.string().max(500) })),
      [],
    ),
    startedAt: z.datetime().optional(),
    finishedAt: z.datetime().optional(),
    /**
     * Who asked for it. `undefined` for a deploy started by CI under a key
     * rather than by a person.
     */
    createdBy: z.uuid().optional(),
    /**
     * The copy's persona mode when this deployment was queued (#Q4596): what
     * its secret set carried. A ticket is refused until the live deployment
     * shipped a mode other than `off`. Absent on every deployment before it.
     */
    personaMode: personaModeSchema.optional(),
    /**
     * The host command a Bay deploy rode on, for a copy that is a member of
     * a stack (#Q2695): its status follows that command instead of a run in
     * this Worker. Soft, like `artifactId`: the command history is pruned.
     */
    commandId: z.uuid().optional(),
  }),
  indexes: [
    // The Deploy tab: this instance's runs, newest first.
    { columns: ["instanceId"] },
    // The project-wide view, and the rollback lookup.
    { columns: ["projectId"] },
    // The Apps list's deployed tag: each instance's newest succeeded run
    // (#Q2682).
    { columns: ["instanceId", "status", "createdAt"] },
    // The dashboard cards: a project's runs by date (#Q2682).
    { columns: ["projectId", "createdAt"] },
    { columns: ["commandId"] },
  ],
});

export type Deployment = Infer<typeof deployments.schema>;
