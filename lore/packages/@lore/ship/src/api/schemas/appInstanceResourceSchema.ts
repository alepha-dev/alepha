import { accounts, machines } from "@lore/core/schemas";
import { type Infer, z } from "alepha";

import { appInstances } from "../entities/appInstances.ts";
import { deployments } from "../entities/deployments.ts";
import { sigilResourceSchema } from "./sigilResourceSchema.ts";

/**
 * One deployed copy of an app, as every surface that renders one sees it: the
 * row, plus **what it has unlocked**.
 *
 * Derived from the entity rather than hand-copied, which is how
 * `lastSeenHostname` drifted to an unbounded string the last time a resource
 * restated its columns. `createdBy` and `followBy` are dropped: raw uuids
 * nothing on this surface resolves to a person.
 *
 * The two nested summaries are what let a caller render the right tab set from
 * one request. Both are `pick`ed from the schemas that own those rows, so a
 * column added to `sigils` or `accounts` cannot ride along into a browser.
 *
 * ⚠️ There is deliberately no "has artifacts" flag. The presence of a build
 * decides no tab, so the flag would cost a query per row of the list for
 * nothing.
 *
 * Lives here rather than beside the controller because the browser reads it
 * too: `currentInstancesAtom` / `currentInstanceAtom` validate against this
 * schema on every write, and importing it from `AppController.ts` would pull
 * the repositories and the database provider into the client bundle.
 */
export const appInstanceResourceSchema = appInstances.schema
  .omit({ createdBy: true, hostId: true, followBy: true })
  .extend({
    /**
     * The telemetry credential, when this instance has minted one. Its
     * presence is what unlocks Analytics, Vitals and Errors.
     *
     * `name` is not here on purpose: it is a mirror of `"<app>/<env>"`, which
     * the caller already holds as two fields. The address is `instance.url`.
     */
    sigil: sigilResourceSchema
      .pick({
        id: true,
        tokenPrefix: true,
        kinds: true,
        createdAt: true,
        lastSeenAt: true,
        lastSeenHostname: true,
        reportedConfig: true,
        reportedConfigAt: true,
      })
      .optional(),
    /**
     * Where this instance deploys to, when a machine has been chosen: enough
     * to name it on a page and no more.
     */
    machine: machines.schema
      .pick({ id: true, slug: true, label: true })
      .optional(),
    /**
     * Where this instance deploys to when its target is an account rather
     * than a machine (#Q4959): its name and provider, never its secret.
     */
    account: accounts.schema
      .pick({ id: true, name: true, provider: true })
      .optional(),
    /**
     * What this copy is RUNNING: the tag of its newest successful deployment.
     *
     * ⚠️ **Per instance and never the newest artifact pushed for the app.**
     * That would be per app rather than per copy, would say what was BUILT
     * rather than what runs, and would be wrong on the first promotion - which
     * is exactly why #1773 shipped the Apps list with three columns and left
     * the slot empty until `deployments` existed.
     *
     * Absent for a copy that has never had a successful deploy, which is a
     * blank cell rather than a dash: there is no version, not an unknown one.
     *
     * ⚠️ `latest` is a POINTER, not a version. Its bytes may change, so two
     * copies both reading `latest` may be running different builds. Nothing
     * may sort it as a semver, and a filter over this column must not imply
     * that everything on `latest` is one build.
     */
    version: deployments.schema.shape.tag.optional(),
    /**
     * How many of the project's done quests (completed, with a recorded
     * commit) this copy does not run yet (#E154). Absent, never zero, when
     * the copy's quest set is unknown or partial: it never deployed, its run
     * names no commit, or the build came from a shallow clone.
     */
    behind: z.integer().min(0).optional(),
    /**
     * Whether this copy can be upgraded to a stored `latest` archive right now
     * (#Q5568): it has a deploy target, a runnable `latest` archive exists for
     * its app and target runtime, and it is not already running that exact
     * build. Omitted on `brief` reads so project switches pay no extra query.
     */
    canUpgradeLatest: z.boolean().optional(),
    /**
     * The same run with its digest, which is what says which BYTES run here.
     *
     * `state`, `runtime` and `format` come from `getApp` alone, which reads the
     * registry: `current` when a variant of the tag still has this digest,
     * `moved` when the tag has newer bytes, `gone` when the tag was deleted.
     * Absent on the list, which reads as "not looked up", never as `current`.
     */
    deployed: z
      .object({
        tag: deployments.schema.shape.tag,
        sha256: deployments.schema.shape.sha256,
        at: z.string(),
        /**
         * When that run succeeded, which the Apps table's Last deploy column
         * shows (#Q4532). Absent on a run recorded before it was written.
         */
        finishedAt: z.string().optional(),
        state: z.enum(["current", "moved", "gone"]).optional(),
        runtime: z.string().optional(),
        format: z.string().optional(),
      })
      .optional(),
    /**
     * The stack environment this copy is a member of, named: a member deploys
     * through it and takes its host from it (#Q2695).
     */
    stack: z
      .object({
        id: z.uuid(),
        name: z.string(),
        environmentId: z.uuid(),
        env: z.string(),
      })
      .optional(),
    /**
     * The copy's monitor (its HTTP check, else whichever it owns): what the
     * Overview card and the Uptime tab need to know before they load it.
     * `active` is the Monitor switch in the copy's settings (#Q3684, #Q3677).
     */
    monitor: z
      .object({
        id: z.uuid(),
        active: z.boolean(),
      })
      .optional(),
    /**
     * Present when the copy is protected (#Q4615): its secret set holds
     * `SITE_GATE_PASSWORD`. Carries the username when Lore wrote it; never the
     * password.
     */
    siteGate: z.object({ username: z.string().optional() }).optional(),
  });

export type AppInstanceResource = Infer<typeof appInstanceResourceSchema>;
