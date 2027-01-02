import {
  $ownsProject,
  BestEffort,
  ProjectSecurityService,
  auditActor,
  auditScope,
} from "@lore/core/api";
import {
  acceptedRuntimes,
  type Account,
  accounts,
  appNameSchema,
  hostCommandResourceSchema,
  type Machine,
  machines,
  projects,
  releaseTagSchema,
} from "@lore/core/schemas";
import { $inject, z } from "alepha";
import { $repository } from "alepha/orm";
import { $action, BadRequestError, okSchema } from "alepha/server";

import { type AppInstance, appInstances } from "../entities/appInstances.ts";
import { appSecrets } from "../entities/appSecrets.ts";
import { type Artifact, artifacts } from "../entities/artifacts.ts";
import { type Sigil, sigils } from "../entities/sigils.ts";
import { stackEnvironments } from "../entities/stackEnvironments.ts";
import { stacks } from "../entities/stacks.ts";
import {
  type AppInstanceResource,
  appInstanceResourceSchema,
} from "../schemas/appInstanceResourceSchema.ts";
import { appMoveResultSchema } from "../schemas/appMoveResultSchema.ts";
import { personaModeSchema } from "../schemas/personaModeSchema.ts";
import { AppFollowService } from "../services/AppFollowService.ts";
import { AppMoveService } from "../services/AppMoveService.ts";
import { AppPersonaModeService } from "../services/AppPersonaModeService.ts";
import { AppProtectionService } from "../services/AppProtectionService.ts";
import { AppRedeployService } from "../services/AppRedeployService.ts";
import { AppService } from "../services/AppService.ts";
import { ArtifactService } from "../services/ArtifactService.ts";
import { BayRemovalService } from "../services/BayRemovalService.ts";
import {
  type DeployedBuild,
  DeployedBuildService,
} from "../services/DeployedBuildService.ts";
import { LiveQuestService } from "../services/LiveQuestService.ts";
import { ShipAudits } from "../services/ShipAudits.ts";
import { TeardownService } from "../services/TeardownService.ts";
import { UptimeMonitorOwners } from "../services/UptimeMonitorOwners.ts";

export type { AppInstanceResource };

/**
 * The instances of a project: every deployed copy of every app, and the
 * two-name row an operator creates by typing them.
 *
 * **Reads member-gated, mutations owner-gated**, the split `SigilController`
 * uses and the rest of the app follows. Nothing here mints a credential: a
 * sigil is an unlock added from the instance's own Settings (#1769), which is
 * the whole point of the level.
 *
 * ⚠️ The path segments are `:app` and `:env`, never `:id` or `:name`. The
 * router keeps one param node per position, so two routes naming different
 * segments the same thing collapse onto one key, the outer one wins, and the
 * inner param arrives missing. `/projects/:projectId` already owns `id` at an
 * outer position.
 *
 * ⚠️ Two segments and never a joined slug. `APP_NAME_PATTERN` allows hyphens
 * inside both halves, so `acme-east-production` is genuinely ambiguous between
 * `acme` + `east-production` and `acme-east` + `production`; both are legal rows
 * that can coexist, and a lookup by the joined string returns two and picks
 * one. The collision is silent, so it can never be the URL.
 */
export class AppController {
  protected instances = $repository(appInstances);
  protected sigils = $repository(sigils);
  protected machineRows = $repository(machines);
  protected stackEnvironments = $repository(stackEnvironments);
  protected stacks = $repository(stacks);
  protected secretRows = $repository(appSecrets);
  protected artifactRows = $repository(artifacts);
  protected personaModes = $inject(AppPersonaModeService);
  protected protection = $inject(AppProtectionService);
  protected redeploys = $inject(AppRedeployService);
  protected follows = $inject(AppFollowService);
  protected moves = $inject(AppMoveService);
  protected projectRows = $repository(projects);
  protected security = $inject(ProjectSecurityService);
  protected service = $inject(AppService);
  protected builds = $inject(DeployedBuildService);
  protected readonly liveQuests = $inject(LiveQuestService);
  protected artifacts = $inject(ArtifactService);
  protected readonly teardown = $inject(TeardownService);
  protected readonly monitorOwners = $inject(UptimeMonitorOwners);
  protected readonly bay = $inject(BayRemovalService);
  protected readonly bestEffort = $inject(BestEffort);
  protected readonly accountRows = $repository(accounts);
  protected audits = $inject(ShipAudits);

  /**
   * Every instance in the project, plus the distinct app names.
   *
   * The names ride along rather than getting an endpoint of their own: the
   * create dialog's combobox (#1772) and MCP (#1778) both want exactly the
   * `GROUP BY app` of the rows already being returned, and a second request
   * for a projection of the first one is a request that can disagree with it.
   *
   * Member-gated, like `listSigils` before it: the list is an inventory of
   * what this project runs, which is what the sidebar, the errors filter and
   * the insights page all mean, and none of those is owner-only.
   */
  listApps = $action({
    use: [$ownsProject({ requires: "app:read", param: "projectId" })],
    method: "GET",
    path: "/projects/:projectId/apps",
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({
        /**
         * Leave out each copy's `behind` count (#Q5169). Counting it reads
         * every quest of the project with recorded commits (3,241 on a big
         * one), and the project loader, the router and the sidebar never
         * show it: only the Apps table does, and it asks without `brief`.
         */
        brief: z.boolean().optional(),
      }),
      response: z.object({
        items: z.array(appInstanceResourceSchema),
        apps: z.array(z.string()),
      }),
    },
    handler: async ({ params, query, user }) => {
      // A monitor made before monitors belonged to an app gets one (#Q3657).
      // The list is read beside that check, not after it (#Q5178): the check
      // nearly always finds nothing, and only when it attached a monitor,
      // which may have made an app, is the list read again.
      const read = () =>
        this.instances.findMany({
          where: { projectId: { eq: params.projectId } },
          orderBy: [
            { column: "app", direction: "asc" },
            { column: "env", direction: "asc" },
          ],
        });
      const [adopted, first] = await Promise.all([
        this.monitorOwners.adopt(params.projectId),
        read(),
      ]);
      const rows = adopted > 0 ? await read() : first;

      const items = await this.toResources(rows, {
        behind: !query.brief,
        upgradeEligibility: !query.brief,
      });
      return {
        items,
        // Sorted because the rows are: the combobox offers them in the order
        // the table reads in.
        apps: [...new Set(rows.map((row) => row.app))],
      };
    },
  });

  /**
   * One instance by its pair.
   *
   * The `projectId` filter inside {@link AppService.load} is the cross-project
   * guard: without it a pair from another project would resolve and the
   * membership check would have passed on the wrong project.
   */
  getApp = $action({
    use: [$ownsProject({ requires: "app:read", param: "projectId" })],
    method: "GET",
    path: "/projects/:projectId/apps/:app/:env",
    schema: {
      params: z.object({
        projectId: z.integer(),
        app: appNameSchema,
        env: appNameSchema,
      }),
      response: appInstanceResourceSchema,
    },
    handler: async ({ params, user }) => {
      const instance = await this.service.load(
        params.projectId,
        params.app,
        params.env,
      );
      const resource = await this.toResource(instance);
      return resource.deployed
        ? {
            ...resource,
            deployed: await this.located(
              params.projectId,
              instance.app,
              resource.deployed,
            ),
          }
        : resource;
    },
  });

  /**
   * Create an instance by typing two names. Mints nothing.
   *
   * Audited like a sigil create, because the row IS the deploy target: epic
   * #1's deploy resolves a host from it, so who created it is a question
   * somebody comes back to.
   */
  createApp = $action({
    use: [
      $ownsProject({
        requires: "app:manage",
        param: "projectId",
        capability: { key: "ship", action: "create an app instance" },
      }),
    ],
    method: "POST",
    path: "/projects/:projectId/apps",
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: z.object({
        /**
         * The app, e.g. `acme`. Trimmed and lowercased before it is validated,
         * so `Acme` is accepted and stored as `acme` rather than refused.
         */
        app: appNameSchema,
        /**
         * Which copy, e.g. `production`. Free text within the same charset;
         * nothing parses it, and nothing may start.
         */
        env: appNameSchema,
        /**
         * Where this copy lives, if the operator already knows. Optional: the
         * address is normally the host the app reports from.
         */
        url: z.string().max(2048).optional(),
        /**
         * Mint this copy's sigil and put its key straight into the copy's
         * environment, so a deploy that follows reports without anybody
         * pasting a credential.
         *
         * ⚠️ Only meaningful HERE. `sigils` keeps a hash, so the key can be
         * stored at the moment it is minted and never afterwards.
         */
        sigil: z.boolean().optional(),
        /**
         * This copy's data may be deleted with it.
         *
         * ⚠️ **Settable here and nowhere else.** `updateApp` has no such field
         * and must never grow one: a flag that could be flipped later would be
         * flipped on the copy somebody wants to tidy away, which is exactly
         * the copy whose database matters. Declared at creation it is a claim
         * about a copy that holds nothing yet.
         */
        ephemeral: z.boolean().optional(),
      }),
      response: appInstanceResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      const instance = await this.service.create({
        projectId: params.projectId,
        app: body.app,
        env: body.env,
        ...(body.url === undefined ? {} : { url: body.url }),
        ...(body.ephemeral === undefined ? {} : { ephemeral: body.ephemeral }),
        createdBy: user.id,
      });

      if (body.sigil) {
        await this.service.provisionSigil(instance, { createdBy: user.id });
      }

      await this.audits.app.logSuccess("create", {
        ...auditActor(user),
        ...auditScope(params.projectId),
        resourceType: "app",
        resourceId: instance.id,
        description: `${instance.app}/${instance.env}`,
      });

      return this.toResource(instance);
    },
  });

  /**
   * Rename either half, pin the address, or point it at a deploy target.
   *
   * Every key optional and an absent one meaning "leave it alone", the shape
   * `updateSigil` has and every settings row in this app relies on: the name
   * fields, the URL field and the target select are separate surfaces, and
   * each PATCHes only what it owns.
   *
   * `url` follows the empty-string-clears rule, because it is an override
   * whose absence is meaningful; the two names have no such reading, since an
   * instance without them has no URL segment.
   *
   * ⚠️ The rename and the target are two service calls in one handler and are
   * not wrapped in a transaction. A caller that sends both and half-fails
   * leaves a renamed instance pointing at the old target, which a second PATCH
   * fixes; the alternative is a transaction around a method that writes two
   * tables, and the mirror write inside it is the thing that must not be split
   * from its rename - which is why THAT pair lives in one method.
   */
  updateApp = $action({
    use: [
      $ownsProject({
        requires: "app:manage",
        param: "projectId",
        capability: { key: "ship", action: "update an app instance" },
      }),
    ],
    method: "PATCH",
    path: "/projects/:projectId/apps/:app/:env",
    schema: {
      params: z.object({
        projectId: z.integer(),
        app: appNameSchema,
        env: appNameSchema,
      }),
      body: z.object({
        app: appNameSchema.optional(),
        env: appNameSchema.optional(),
        /**
         * The empty string clears the pin and hands the address back to the
         * host the app reports from.
         */
        url: z.string().max(2048).optional(),
        /**
         * `null` clears the deploy target. An account serving `deploy` in
         * this project (#Q4959), exclusive with `machineId`: setting one clears
         * the other. Moving a deployed Cloudflare copy is refused unless the account writes into the same Cloudflare account.
         */
        accountId: z.uuid().nullable().optional(),
        /**
         * `null` clears the deploy target. A machine lent to this project,
         * exclusive with `accountId`: setting one clears the other. A copy that runs as a Cloudflare
         * Worker is refused.
         */
        machineId: z.uuid().nullable().optional(),
        /**
         * The hosts a Bay copy answers on, canonical first, sent on its next
         * deploy. `null` or `[]` clears them, leaving the domains to Bay
         * (#Q3796).
         */
        domains: z.array(z.string().max(253)).max(20).nullable().optional(),
        /**
         * Who may sign in as this copy's personas (#Q4596). A copy that has
         * deployed is redeployed on its own about a minute later (#Q4603); a
         * copy that never did carries it on its first deploy.
         */
        personaMode: personaModeSchema.optional(),
        /**
         * Required to turn a mode other than `off` on for an env named
         * `production`.
         */
        confirmProduction: z.boolean().optional(),
        /**
         * The tag this copy follows (#Q5853): a new build of the app pushed
         * under it is deployed here, as the member who pushed it. `null`
         * stops following, and drops a deploy still owed.
         */
        followTag: releaseTagSchema.nullable().optional(),
      }),
      response: appInstanceResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      let instance = await this.service.load(
        params.projectId,
        params.app,
        params.env,
      );

      if (body.app !== undefined || body.env !== undefined) {
        instance = await this.service.rename(instance, {
          ...(body.app === undefined ? {} : { app: body.app }),
          ...(body.env === undefined ? {} : { env: body.env }),
        });
      }
      if (body.url !== undefined) {
        // The copy's monitor checks this address (#Q3684): clearing it while
        // Monitor is on is refused, and a new one moves the check with it.
        if (body.url.trim() === "") {
          await this.monitorOwners.assertAddressCanClear(instance);
        }
        instance = await this.service.setUrl(instance, body.url);
        await this.monitorOwners.followAddress(instance);
      }
      if (body.accountId && body.machineId) {
        throw new BadRequestError(
          "A copy deploys to one account or machine, not both.",
        );
      }
      if (body.machineId !== undefined) {
        instance = await this.service.setMachine(instance, body.machineId);
      }
      if (body.accountId !== undefined) {
        instance = await this.service.setAccount(instance, body.accountId);
      }
      if (body.domains !== undefined) {
        instance = await this.service.setDomains(instance, body.domains);
      }
      if (body.personaMode !== undefined) {
        instance = await this.personaModes.setMode(instance, body.personaMode, {
          confirmProduction: body.confirmProduction,
          updatedBy: user?.id,
        });
      }
      if (body.followTag !== undefined) {
        instance = await this.follows.setTag(instance, body.followTag);
      }

      await this.audits.app.logSuccess("update", {
        ...auditActor(user),
        ...auditScope(params.projectId),
        resourceType: "app",
        resourceId: instance.id,
        description: `${instance.app}/${instance.env}`,
      });

      return this.toResource(instance);
    },
  });

  /**
   * Give an app, with all its copies, to another project (#Q6238). Nothing is
   * redeployed. The rest of what it takes, here and in the target, is
   * `AppMoveService`'s to check.
   */
  moveApp = $action({
    use: [
      $ownsProject({
        requires: "app:manage",
        param: "projectId",
        capability: { key: "ship", action: "move an app" },
      }),
    ],
    method: "POST",
    path: "/projects/:projectId/apps/:app/move",
    schema: {
      params: z.object({ projectId: z.integer(), app: appNameSchema }),
      body: z.object({ projectId: z.integer() }),
      response: appMoveResultSchema,
    },
    handler: async ({ params, body, user }) => {
      const result = await this.moves.move(
        params.projectId,
        params.app,
        body.projectId,
        user,
      );
      // In both projects: one lost an app, the other gained it.
      const nameOf = (it: { id: number; slug?: string }) =>
        it.slug ?? `#${it.id}`;
      for (const [projectId, description] of [
        [result.from.id, `${result.app}: moved to ${nameOf(result.to)}`],
        [result.to.id, `${result.app}: moved from ${nameOf(result.from)}`],
      ] as const) {
        await this.audits.app.logSuccess("move", {
          ...auditActor(user),
          ...auditScope(projectId),
          resourceType: "app",
          resourceId: result.app,
          description,
        });
      }
      return result;
    },
  });

  /**
   * Protect the app (#Q4615): turn the copy's site gate on, or change its
   * credential. An empty password is generated; a typed one is at least 10
   * characters. Answers the credential once. The service redeploys the copy
   * on its own about a minute later (#Q4603).
   */
  protectApp = $action({
    use: [
      $ownsProject({
        requires: "app:manage",
        param: "projectId",
        capability: { key: "ship", action: "protect an app copy" },
      }),
    ],
    method: "PUT",
    path: "/projects/:projectId/apps/:app/:env/protection",
    schema: {
      params: z.object({
        projectId: z.integer(),
        app: appNameSchema,
        env: appNameSchema,
      }),
      body: z.object({
        username: z.string().max(64).optional(),
        password: z.string().max(200).optional(),
      }),
      response: z.object({
        username: z.string(),
        password: z.string(),
        generated: z.boolean(),
      }),
    },
    handler: async ({ params, body, user }) => {
      const instance = await this.service.load(
        params.projectId,
        params.app,
        params.env,
      );
      const project = await this.projectRows.findById(params.projectId);
      const credential = await this.protection.protect(instance, {
        username: body.username,
        password: body.password,
        projectSlug: project?.slug || `project-${params.projectId}`,
        updatedBy: user?.id,
      });
      await this.audits.app.logSuccess("update", {
        ...auditActor(user),
        ...auditScope(params.projectId),
        resourceType: "app",
        resourceId: instance.id,
        description: `${instance.app}/${instance.env}: protected`,
      });
      return credential;
    },
  });

  /**
   * Turn the copy's site gate off: both rows go, and the copy redeploys on
   * its own about a minute later.
   */
  unprotectApp = $action({
    use: [
      $ownsProject({
        requires: "app:manage",
        param: "projectId",
        capability: { key: "ship", action: "protect an app copy" },
      }),
    ],
    method: "DELETE",
    path: "/projects/:projectId/apps/:app/:env/protection",
    schema: {
      params: z.object({
        projectId: z.integer(),
        app: appNameSchema,
        env: appNameSchema,
      }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      const instance = await this.service.load(
        params.projectId,
        params.app,
        params.env,
      );
      await this.protection.unprotect(instance);
      await this.audits.app.logSuccess("update", {
        ...auditActor(user),
        ...auditScope(params.projectId),
        resourceType: "app",
        resourceId: instance.id,
        description: `${instance.app}/${instance.env}: unprotected`,
      });
      return { ok: true };
    },
  });

  /**
   * The copy's site gate credential, opened, under `app:manage`: what a
   * script sends as `x-site-gate: <username>:<password>`.
   */
  getAppProtection = $action({
    use: [
      $ownsProject({
        requires: "app:manage",
        param: "projectId",
      }),
    ],
    method: "GET",
    path: "/projects/:projectId/apps/:app/:env/protection",
    schema: {
      params: z.object({
        projectId: z.integer(),
        app: appNameSchema,
        env: appNameSchema,
      }),
      response: z.object({
        protected: z.boolean(),
        username: z.string().optional(),
        password: z.string().optional(),
      }),
    },
    handler: async ({ params, reply }) => {
      reply.setHeader("cache-control", "no-store");
      const instance = await this.service.load(
        params.projectId,
        params.app,
        params.env,
      );
      const credential = await this.protection.reveal(instance);
      return credential
        ? { protected: true, ...credential }
        : { protected: false };
    },
  });

  /**
   * Deploy again the build the copy runs, so a change to its environment
   * (protection, persona mode) takes effect now (#Q4615, #Q4603).
   * A change redeploys the copy on its own a minute later; this is the
   * "Try again" Settings offers when that redeploy was blocked (#Q4796), and
   * it clears what the copy was owed once it queues.
   */
  redeployApp = $action({
    use: [
      $ownsProject({
        requires: "deploy:manage",
        param: "projectId",
        capability: { key: "ship", option: "deploy", action: "redeploy" },
      }),
    ],
    method: "POST",
    path: "/projects/:projectId/apps/:app/:env/redeploy",
    schema: {
      params: z.object({
        projectId: z.integer(),
        app: appNameSchema,
        env: appNameSchema,
      }),
      body: z.object({ reason: z.string().max(200).optional() }),
      response: z.object({ deploymentId: z.uuid() }),
    },
    handler: async ({ params, body, user }) => {
      const instance = await this.service.load(
        params.projectId,
        params.app,
        params.env,
      );
      const row = await this.redeploys.redeployNow(
        instance,
        body.reason ?? "Redeployed from Lore",
        user?.id,
      );
      return { deploymentId: row.id };
    },
  });

  /**
   * Remove an instance, and the sigil it holds.
   *
   * A warning, like deleting a sigil, and for the same reason: the four
   * aggregate tables cascade on `sigilId`, so this takes that copy's views,
   * uniques, vitals and error groups with it. Errors survive
   * (`projectErrors.sigilId` is `ON DELETE SET NULL`): a triage decision outlives
   * the credential that surfaced it.
   *
   * ⚠️ **Deleting an instance undeploys nothing**, and is refused while the
   * copy still runs on its Bay (#Q3153). It removes Lore's record of
   * a deployed copy, not the copy.
   */
  /**
   * Give an existing copy a sigil and store its key, idempotently.
   *
   * The same operation `createApp`'s `sigil` flag runs, reachable for a copy
   * that already exists - which is what `lore apps deploy --sigil` needs,
   * since that command deliberately never creates a copy.
   *
   * ⚠️ Answers `minted: false` for a copy already carrying its key rather than
   * refusing, so a `--sigil` left in a CI command does not fail every run
   * after the first. A copy whose sigil exists with no stored key IS refused:
   * see `AppService.provisionSigil` for why that one cannot be repaired.
   */
  ensureAppSigil = $action({
    use: [
      $ownsProject({
        requires: "sigil:manage",
        param: "projectId",
        capability: { key: "ship", action: "mint a sigil" },
      }),
    ],
    method: "POST",
    path: "/projects/:projectId/apps/:app/:env/sigil",
    schema: {
      params: z.object({
        projectId: z.integer(),
        app: appNameSchema,
        env: appNameSchema,
      }),
      response: z.object({ minted: z.boolean() }),
    },
    handler: async ({ params, user }) => {
      const instance = await this.service.load(
        params.projectId,
        params.app,
        params.env,
      );

      const result = await this.service.provisionSigil(instance, {
        createdBy: user.id,
      });

      if (result.minted) {
        // A sigil is a credential, so its whole life is audited and kept
        // longer than the rest.
        await this.audits.sigil.logSuccess("create", {
          ...auditActor(user),
          ...auditScope(params.projectId),
          resourceType: "sigil",
          resourceId: instance.id,
          description: `${instance.app}/${instance.env}`,
        });
      }

      return result;
    },
  });

  /**
   * Remove what this copy's deploys created.
   *
   * ⚠️ **Its own verb, and never a side effect.** Deleting the copy, deleting
   * the project and withdrawing the target all leave the cloud resources
   * alone: destroying somebody's database is not something to infer from a
   * tidy-up. This is the one action that does it, and it says so.
   *
   * ⚠️ The confirmation is the copy's own `app/env`, typed. A checkbox is a
   * reflex; typing the name is the only confirmation that requires reading
   * which copy is about to lose its database.
   *
   * On a machine it queues a `remove` instead (#Q3153,
   * folio #F1455): the copy stops being served and is unregistered, and its
   * database, uploads and `.env` stay on the machine. The answer names the
   * queued command, which `getAppRemoval` follows; `removed` stays empty until
   * the machine has done it, because nothing has been removed yet.
   */
  destroyAppResources = $action({
    use: [
      $ownsProject({
        requires: "app:manage",
        param: "projectId",
        capability: { key: "ship", action: "destroy an app's resources" },
      }),
    ],
    method: "POST",
    path: "/projects/:projectId/apps/:app/:env/destroy",
    // About seven Cloudflare calls still wait on one another for a copy with
    // every resource (list the queues, unbind, the Worker, the queue then its
    // dead-letter queue, the bucket's listing then its delete), at about half a
    // second each (#Q6496). The rest is room for a bucket to empty: two more
    // calls per 1000 objects, with no upper bound.
    rules: {
      "request.slow-action": {
        limit: 10_000,
        reason:
          "deletes the copy's resources over several outbound Cloudflare calls that must follow one another, and empties its bucket when the copy is ephemeral",
      },
    },
    description:
      "Delete the Worker, queue and cache this copy uses (its database and bucket are kept), or, on a machine, queue the removal of the copy from the machine, its data kept.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        app: appNameSchema,
        env: appNameSchema,
      }),
      body: z.object({
        /**
         * The copy's `app/env`, typed by whoever is asking.
         */
        confirm: z.string().min(1).max(200),
      }),
      response: z.object({
        removed: z.array(z.string()),
        /**
         * What was deliberately left standing, named so an operator reads that
         * their data is still there rather than assuming either way.
         */
        kept: z.array(z.string()),
        failed: z.array(
          z.object({ resource: z.string(), message: z.string() }),
        ),
        /**
         * On a machine: the `remove` queued for it, and the machine's
         * slug. Follow it with `getAppRemoval`.
         */
        removal: z
          .object({
            command: hostCommandResourceSchema,
            host: z.string(),
          })
          .optional(),
      }),
    },
    handler: async ({ params, body, user }) => {
      const instance = await this.service.load(
        params.projectId,
        params.app,
        params.env,
      );
      const onBay = Boolean(instance.machineId);

      const expected = `${instance.app}/${instance.env}`;
      if (body.confirm.trim() !== expected) {
        throw new BadRequestError(
          onBay
            ? `Type "${expected}" to confirm. This stops serving the copy on its machine and unregisters it there; its database, uploads and .env are KEPT on the machine.`
            : `Type "${expected}" to confirm. This deletes the Worker, the queue and the cache namespace; the database and the bucket are KEPT.`,
        );
      }

      if (onBay) {
        const queued = await this.bay.removeCopy(instance, user.id);
        await this.audits.app.logSuccess("destroy", {
          ...auditActor(user),
          ...auditScope(params.projectId),
          severity: "warning",
          resourceType: "app",
          resourceId: instance.id,
          description: `${expected}: removal queued on ${queued.host.slug}, data kept on the machine`,
        });
        return {
          removed: [],
          kept: ["database", "uploads", ".env"],
          failed: [],
          removal: { command: queued.command, host: queued.host.slug },
        };
      }

      const result = await this.teardown.destroy(instance);

      // ⚠️ Nothing after the destruction may fail the request. The resources
      // are already gone by this line, so an error here does not undo them -
      // it reports "500" for work that succeeded, which is how an operator
      // retries a destroy that already ran and how a partial teardown becomes
      // invisible. This exact call shipped naming an action the audit did not
      // declare, and the 500 it raised hid a Worker and a database that had
      // just been deleted.
      //
      // Nor does a client that left stop it (#Q6942).
      await this.bestEffort.finish(async () => {
        try {
          await this.audits.app.logSuccess("destroy", {
            ...auditActor(user),
            ...auditScope(params.projectId),
            severity: "warning",
            resourceType: "app",
            resourceId: instance.id,
            description: `${expected}: removed ${result.removed.join(", ") || "nothing"}, kept ${result.kept.join(", ") || "nothing"}`,
          });
        } catch (error) {
          this.bestEffort.report(
            "Could not audit a destroy that already happened",
            error,
            { instanceId: instance.id, removed: result.removed },
          );
        }
      });

      return result;
    },
  });

  /**
   * One removal `destroyAppResources` queued for a copy on a machine, so a
   * terminal can follow it to `done` or `failed`. Scoped on the copy's machine
   * and machine name, like a backup command.
   */
  getAppRemoval = $action({
    use: [$ownsProject({ param: "projectId", requires: "app:read" })],
    method: "GET",
    path: "/projects/:projectId/apps/:app/:env/destroy/:commandId",
    schema: {
      params: z.object({
        projectId: z.integer(),
        app: appNameSchema,
        env: appNameSchema,
        commandId: z.uuid(),
      }),
      response: hostCommandResourceSchema,
    },
    handler: async ({ params }) => {
      const instance = await this.service.load(
        params.projectId,
        params.app,
        params.env,
      );
      return this.bay.readCopyRemoval(instance, params.commandId);
    },
  });

  deleteApp = $action({
    use: [
      $ownsProject({
        requires: "app:manage",
        param: "projectId",
        capability: { key: "ship", action: "delete an app instance" },
      }),
    ],
    method: "DELETE",
    path: "/projects/:projectId/apps/:app/:env",
    schema: {
      params: z.object({
        projectId: z.integer(),
        app: appNameSchema,
        env: appNameSchema,
      }),
      body: z
        .object({
          /**
           * Delete the copy even though Lore still records resources for it.
           *
           * ⚠️ They are not tidied up - they are forgotten, and no screen will
           * name them again. For a copy whose resources were removed by hand.
           */
          forget: z.boolean().optional(),
        })
        .optional(),
      response: okSchema,
    },
    handler: async ({ params, body, user }) => {
      const instance = await this.service.load(
        params.projectId,
        params.app,
        params.env,
      );

      // ⚠️ Refused while the target still holds what this copy's deploys made.
      // The record lives on this row, so deleting it does not orphan the
      // resources - it makes them UNREACHABLE, with nothing left anywhere that
      // knows their names. `forget` is for a copy whose resources somebody
      // removed by hand, which is a real state and not one Lore can detect.
      if (!body?.forget && this.teardown.holdsResources(instance)) {
        throw new BadRequestError(
          `${instance.app}/${instance.env} still has a Worker, database or bucket that Lore created. Destroy those first, or pass \`forget\` to delete this copy and leave them - after which nothing will know their names.`,
        );
      }
      // ⚠️ The same refusal for a copy still running on its machine (#Q3153):
      // forgotten first, it keeps serving with nothing in Lore that can
      // remove it. `forget` stays the way out, for a machine that is gone.
      if (!body?.forget && (await this.bay.stillDeployed(instance))) {
        throw new BadRequestError(
          `${instance.app}/${instance.env} still runs on its machine. Remove it from the machine first (\`lore apps destroy\`), or pass \`forget\` to delete this copy and leave it running.`,
        );
      }

      await this.service.delete(instance);

      await this.audits.app.logSuccess("delete", {
        ...auditActor(user),
        ...auditScope(params.projectId),
        severity: "warning",
        resourceType: "app",
        resourceId: instance.id,
        description: `${instance.app}/${instance.env}`,
      });

      return { ok: true };
    },
  });

  /**
   * A batch of rows with their unlocks, in two queries rather than two per
   * row.
   *
   * `inArray` over the ids this project's own rows carry, so the list is
   * bounded by the project's instance count.
   */
  protected async toResources(
    rows: AppInstance[],
    options: { behind?: boolean; upgradeEligibility?: boolean } = {},
  ): Promise<AppInstanceResource[]> {
    if (rows.length === 0) {
      return [];
    }

    const sigilIds = [
      ...new Set(rows.flatMap((row) => (row.sigilId ? [row.sigilId] : []))),
    ];
    const machineIds = [
      ...new Set(rows.flatMap((row) => (row.machineId ? [row.machineId] : []))),
    ];
    const accountIds = [
      ...new Set(rows.flatMap((row) => (row.accountId ? [row.accountId] : []))),
    ];

    const environmentIds = [
      ...new Set(
        rows.flatMap((row) =>
          row.stackEnvironmentId ? [row.stackEnvironmentId] : [],
        ),
      ),
    ];

    const [
      sigilRows,
      machineList,
      accountRows,
      deployedBuilds,
      stackSummaries,
      monitors,
      behind,
      gateRows,
      latestArchives,
    ] = await Promise.all([
      sigilIds.length
        ? this.sigils.findMany({ where: { id: { inArray: sigilIds } } })
        : Promise.resolve([]),
      machineIds.length
        ? this.machineRows.findMany({
            where: { id: { inArray: machineIds } },
            columns: ["id", "slug", "label"],
          })
        : Promise.resolve([]),
      accountIds.length
        ? this.accountRows.findMany({
            where: { id: { inArray: accountIds } },
            columns: ["id", "name", "provider"],
          })
        : Promise.resolve([]),
      this.builds.latest(rows.map((row) => row.id)),
      this.stackSummaries(environmentIds),
      this.monitorOwners.ofCopies(rows.map((row) => row.id)),
      // How many done quests each copy does not run yet (#E154): one read
      // for every row, never one per row.
      options.behind === false
        ? Promise.resolve(new Map<string, number>())
        : this.liveQuests.behindCounts(
            rows[0]?.projectId as number,
            rows.map((row) => row.id),
          ),
      // Whether each copy is protected (#Q4596, #Q4615): its site gate rows,
      // in one read for every row.
      this.secretRows.findMany({
        where: {
          instanceId: { inArray: rows.map((row) => row.id) },
          key: { inArray: ["SITE_GATE_USERNAME", "SITE_GATE_PASSWORD"] },
        },
      }),
      // Runnable `latest` archives for the project (#Q5568): one batched read
      // when `listApps` runs non-brief, skipped on `brief` reads so project
      // switches pay no extra round trip.
      options.upgradeEligibility
        ? this.artifactRows.findMany({
            where: {
              projectId: { eq: rows[0]?.projectId as number },
              tag: { eq: ArtifactService.MUTABLE_TAG },
              format: { eq: ArtifactService.ARCHIVE },
            },
            columns: ["app", "runtime", "runtimes", "sha256"],
          })
        : Promise.resolve(undefined),
    ]);
    const gates = new Map<string, { username?: string; password: boolean }>();
    for (const secret of gateRows) {
      const gate = gates.get(secret.instanceId) ?? { password: false };
      if (secret.key === "SITE_GATE_PASSWORD") gate.password = true;
      else if (secret.value) gate.username = secret.value;
      gates.set(secret.instanceId, gate);
    }

    const latestByApp = new Map<
      string,
      Array<Pick<Artifact, "app" | "runtime" | "runtimes" | "sha256">>
    >();
    if (latestArchives) {
      for (const archive of latestArchives) {
        const list = latestByApp.get(archive.app);
        if (list) list.push(archive);
        else latestByApp.set(archive.app, [archive]);
      }
    }

    const bySigil = new Map(sigilRows.map((row) => [row.id, row]));
    const byMachine = new Map(machineList.map((row) => [row.id, row]));
    const byAccount = new Map(accountRows.map((row) => [row.id, row]));

    return rows.map((row) => {
      const deployedBuild = deployedBuilds.get(row.id);
      const resource = this.project(
        row,
        row.sigilId ? bySigil.get(row.sigilId) : undefined,
        row.machineId ? byMachine.get(row.machineId) : undefined,
        deployedBuild,
        row.stackEnvironmentId
          ? stackSummaries.get(row.stackEnvironmentId)
          : undefined,
        row.accountId ? byAccount.get(row.accountId) : undefined,
      );
      const monitor = monitors.get(row.id);
      const count = behind.get(row.id);
      const gate = gates.get(row.id);
      return {
        ...resource,
        ...(gate?.password
          ? { siteGate: gate.username ? { username: gate.username } : {} }
          : {}),
        ...(monitor ? { monitor } : {}),
        ...(count === undefined ? {} : { behind: count }),
        ...(latestArchives === undefined
          ? {}
          : {
              canUpgradeLatest: this.canUpgradeLatestOf(
                row,
                deployedBuild,
                latestByApp,
              ),
            }),
      };
    });
  }

  /**
   * Whether `startDeploy({ tag: "latest" })` has a runnable `latest` archive
   * for this copy that differs from what it is currently running (#Q5568).
   * Mirrors `DeployService.queue`'s `acceptedRuntimes` archive preference order.
   */
  protected canUpgradeLatestOf(
    row: AppInstance,
    deployed: DeployedBuild | undefined,
    latestByApp: Map<
      string,
      Array<Pick<Artifact, "app" | "runtime" | "runtimes" | "sha256">>
    >,
  ): boolean {
    const targetType =
      row.machineId || row.stackEnvironmentId
        ? ("bay" as const)
        : row.accountId
          ? ("cloudflare" as const)
          : undefined;
    if (!targetType) return false;

    const appArchives = latestByApp.get(row.app);
    if (!appArchives?.length) return false;

    const accepted = acceptedRuntimes(targetType);
    const selected = accepted
      .map(
        (runtime) =>
          appArchives.find((it) => it.runtime === runtime) ??
          appArchives.find((it) =>
            ArtifactService.runtimesOf(it).includes(runtime),
          ),
      )
      .find((it) => it !== undefined);
    if (!selected) return false;

    return (
      !deployed ||
      deployed.tag !== ArtifactService.MUTABLE_TAG ||
      deployed.sha256 !== selected.sha256
    );
  }

  /**
   * The stack and environment names of the members among these copies,
   * keyed by environment id: two batched reads, never one per row.
   */
  protected async stackSummaries(
    environmentIds: string[],
  ): Promise<
    Map<
      string,
      { id: string; name: string; environmentId: string; env: string }
    >
  > {
    if (environmentIds.length === 0) {
      return new Map();
    }
    const environments = await this.stackEnvironments.findMany({
      where: { id: { inArray: environmentIds } },
    });
    const stackRows = environments.length
      ? await this.stacks.findMany({
          where: {
            id: { inArray: [...new Set(environments.map((e) => e.stackId))] },
          },
        })
      : [];
    const byStack = new Map(stackRows.map((row) => [row.id, row]));
    const out = new Map<
      string,
      { id: string; name: string; environmentId: string; env: string }
    >();
    for (const environment of environments) {
      const stack = byStack.get(environment.stackId);
      if (stack) {
        out.set(environment.id, {
          id: stack.id,
          name: stack.name,
          environmentId: environment.id,
          env: environment.env,
        });
      }
    }
    return out;
  }

  /**
   * Where the build a copy runs stands in the registry now.
   *
   * On `getApp` alone: the list shows a tag and has no use for this, and an
   * artifact read per row is what `toResources` exists to avoid.
   */
  protected async located(
    projectId: number,
    app: string,
    deployed: NonNullable<AppInstanceResource["deployed"]>,
  ): Promise<NonNullable<AppInstanceResource["deployed"]>> {
    const variants = await this.artifacts.list({
      projectId,
      app,
      tag: deployed.tag,
    });
    const match = variants.find((it) => it.sha256 === deployed.sha256);
    if (match) {
      return {
        ...deployed,
        state: "current",
        runtime: match.runtime,
        format: match.format,
      };
    }
    return { ...deployed, state: variants.length ? "moved" : "gone" };
  }

  protected async toResource(
    instance: AppInstance,
  ): Promise<AppInstanceResource> {
    const [resource] = await this.toResources([instance]);
    return resource;
  }

  /**
   * The row plus its unlocks, with nothing else crossing.
   *
   * The two nested shapes are built field by field rather than spread: a
   * spread of the sigil row would carry `tokenHash` into a browser the day
   * somebody widens the query above.
   */
  protected project(
    instance: AppInstance,
    sigil?: Sigil,
    machine?: Pick<Machine, "id" | "slug" | "label">,
    build?: DeployedBuild,
    stack?: { id: string; name: string; environmentId: string; env: string },
    account?: Pick<Account, "id" | "name" | "provider">,
  ): AppInstanceResource {
    return {
      id: instance.id,
      createdAt: instance.createdAt,
      updatedAt: instance.updatedAt,
      projectId: instance.projectId,
      app: instance.app,
      env: instance.env,
      url: instance.url,
      ...(instance.domains?.length ? { domains: instance.domains } : {}),
      sigilId: instance.sigilId,
      accountId: instance.accountId,
      machineId: instance.machineId,
      stackEnvironmentId: instance.stackEnvironmentId,
      ...(stack ? { stack } : {}),
      // Exposed on purpose: whether a destroy may take this copy's database is
      // a property somebody should be able to READ before asking for one.
      ephemeral: instance.ephemeral,
      // The name its target knows this copy by, which a renamed project no
      // longer spells: shown so `project1-…` under `project2` reads as expected.
      resourceName: instance.resourceName,
      personaMode: AppPersonaModeService.modeOf(instance),
      ...(instance.personaModeConfirmed ? { personaModeConfirmed: true } : {}),
      // A redeploy Lore owes the copy and could not queue, with its reason:
      // shown on Settings, which offers Try again (#Q4796).
      // The tag it follows, and an owed deploy of it, waiting or blocked
      // with its reason (#Q5853).
      ...(instance.followTag ? { followTag: instance.followTag } : {}),
      ...(instance.followDueAt ? { followDueAt: instance.followDueAt } : {}),
      ...(instance.followError ? { followError: instance.followError } : {}),
      ...(instance.redeployError
        ? {
            redeployError: instance.redeployError,
            ...(instance.redeployReason
              ? { redeployReason: instance.redeployReason }
              : {}),
          }
        : {}),
      ...(sigil
        ? {
            sigil: {
              id: sigil.id,
              tokenPrefix: sigil.tokenPrefix,
              kinds: sigil.kinds ?? [],
              createdAt: sigil.createdAt,
              lastSeenAt: sigil.lastSeenAt,
              lastSeenHostname: sigil.lastSeenHostname,
              reportedConfig: sigil.reportedConfig,
              reportedConfigAt: sigil.reportedConfigAt,
            },
          }
        : {}),
      ...(machine
        ? {
            machine: {
              id: machine.id,
              slug: machine.slug,
              label: machine.label,
            },
          }
        : {}),
      ...(account
        ? {
            account: {
              id: account.id,
              name: account.name,
              provider: account.provider,
            },
          }
        : {}),
      // Omitted rather than nulled for a copy that has never deployed: the
      // column is blank because there is no version, not because one is
      // unknown.
      ...(build
        ? {
            version: build.tag,
            deployed: {
              tag: build.tag,
              sha256: build.sha256,
              at: build.at,
              ...(build.finishedAt ? { finishedAt: build.finishedAt } : {}),
            },
          }
        : {}),
    };
  }
}
