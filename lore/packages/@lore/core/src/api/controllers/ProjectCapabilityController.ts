import { $inject, z } from "alepha";
import { $action, BadRequestError } from "alepha/server";

import { capabilityKeySchema } from "../schemas/capabilityKeySchema.ts";
import { CapabilityRegistry } from "../schemas/CapabilityRegistry.ts";
import { projectCapabilityStateSchema } from "../schemas/projectCapabilityStateSchema.ts";
import { projectResourceSchema } from "../schemas/projectResourceSchema.ts";
import { $ownsProject } from "../security/$ownsProject.ts";
import { ProjectPermissions } from "../security/ProjectPermissions.ts";
import { BestEffort } from "../services/BestEffort.ts";
import { LoreAudits } from "../services/LoreAudits.ts";
import { ProjectCacheSync } from "../services/ProjectCacheSync.ts";
import { ProjectCapabilityGuards } from "../services/ProjectCapabilityGuards.ts";
import { ProjectCapabilityHooks } from "../services/ProjectCapabilityHooks.ts";
import { ProjectResourceMapper } from "../services/ProjectResourceMapper.ts";
import { ProjectSecurityService } from "../services/ProjectSecurityService.ts";

/**
 * The one write path for a project's capabilities.
 *
 * A controller of its own rather than another key on `updateProjectById`,
 * because it writes a different table under a different rule: `projects` is
 * patched field by field, and a capability is a row that exists or does not.
 *
 * ⚠️ **There is no floor.** Every capability may be turned off, the last one
 * included, and a project with no row at all is a legal state rather than an
 * accident: Activity, Members, Settings and the Reports Members tab still
 * answer, every capability-owned read returns nothing instead of throwing, and
 * turning one back on finds every row exactly where it was. That is the test
 * that the modularity is real, and it is the owner's decision (2026-09-06),
 * reversing the review's first reading. The creation wizard keeps its
 * at-least-one rule, because a wizard is asking a question and "none" is not
 * an answer to it; Settings is not asking anything.
 */
export class ProjectCapabilityController {
  protected readonly bestEffort = $inject(BestEffort);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly registry = $inject(CapabilityRegistry);
  protected readonly projectMapper = $inject(ProjectResourceMapper);
  protected readonly audits = $inject(LoreAudits);
  protected readonly cacheSync = $inject(ProjectCacheSync);
  protected readonly projectPermissions = $inject(ProjectPermissions);
  protected readonly capabilityGuards = $inject(ProjectCapabilityGuards);
  protected readonly capabilityHooks = $inject(ProjectCapabilityHooks);

  /**
   * Declared above the actions on purpose: a `use: [...]` entry reading
   * another field is a field initializer, so a gate declared below its first
   * use is `undefined` at construction time.
   */
  protected ownsAsOwner = (requires: string | string[]) =>
    $ownsProject({ requires, param: "projectId" });

  /**
   * Every capability the registry declares, with whether this project has it
   * on and each option's current value (#Q3141). What `lore project
   * capability list` prints, and what `enable --option` merges into: the
   * write takes options whole, so a client must read them first or flip the
   * ones it did not name. Member-readable, like the project itself.
   */
  listCapabilities = $action({
    use: [$ownsProject({ requires: "project:read", param: "projectId" })],
    method: "GET",
    path: "/projects/:projectId/capabilities",
    description:
      "Every capability, whether this project has it on, and its options.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: z.object({ items: z.array(projectCapabilityStateSchema) }),
    },
    handler: async ({ params }) => {
      const rows = await this.security.capabilities.findMany({
        where: { projectId: { eq: params.projectId } },
      });
      return {
        items: this.registry.all().map((capability) => {
          const row = rows.find((it) => it.key === capability.key);
          const options = this.registry.optionsOf(capability.key, row?.options);
          return {
            key: capability.key,
            name: capability.name,
            enabled: !!row,
            options: capability.options.map((option) => ({
              key: option.key,
              enabled: !!row && options[option.key] === true,
              preselected: option.preselected,
            })),
          };
        }),
      };
    },
  });

  /**
   * Turn one capability on or off, and set its options.
   *
   * ⚠️ **`options` are sent whole and replace what was stored**, the rule
   * `kanbanColumnConfig` and `tagColors` already follow. Removing a key is how
   * it is cleared, and a server-side merge has no way to express that. Absent
   * and `false` read alike, so a client that sends the whole map loses
   * nothing by it.
   *
   * ⚠️ **`enabled: false` deletes the row.** A row exists only for an enabled
   * capability; writing a `false` into one would put the same answer in two
   * places, and the two would eventually disagree. The options a disabled
   * capability had are lost, which is the honest reading of "off": the DATA is
   * kept - disabling hides and never deletes a quest or a folio - but the
   * switch positions inside a capability nobody has are not data.
   *
   * The key is the closed enum, so an unknown one is a 400 rather than a
   * silent no-op. So is an unknown OPTION: `createProject`'s body has been
   * `.partial()` since it existed, and its own comment records that a mistyped
   * feature key is accepted and dropped. This is the smallest change that
   * closes it.
   *
   * Answers the full project resource so one round-trip refreshes both
   * `currentProjectAtom` and `userProjectsAtom`, exactly as
   * `updateProjectById` does for the settings pages today.
   */
  /**
   * ⚠️ `capability:manage`, not `project:update`.
   *
   * Effective access is `application permission AND rank AND capability`, so
   * turning a capability ON widens every rank's effective set at once - the
   * actor's own included. Under `project:update`, which an Admin rank is
   * expected to hold, an Admin could hand themselves every permission their
   * rank already lists but the project had switched off. The subset rule does
   * not catch it: that rule governs what may be GRANTED, and this is a switch.
   *
   * So it is its own string. It was owner-only until #Q3736, when the owner
   * decided an Admin does everything but delete the project: the built-in
   * Admin holds it, and any rank may be given it. `project:update` means the
   * project's identity: title, description, slug, icon, repository URL.
   */
  setCapability = $action({
    use: [this.ownsAsOwner("capability:manage")],
    method: "PUT",
    path: "/projects/:projectId/capabilities/:key",
    description: "Turn one of a project's capabilities on or off.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        key: capabilityKeySchema,
      }),
      body: z.object({
        enabled: z.boolean(),
        /**
         * The switches inside this capability, sent whole. Ignored when
         * `enabled` is false, since the row is about to go.
         */
        options: z.record(z.text(), z.boolean()).optional(),
      }),
      /**
       * The project, PLUS the caller's effective permission set.
       *
       * ⚠️ Not decoration, and not the same as `projectResourceSchema`.
       * Turning a capability on WIDENS what every rank may do - `folio:read`
       * does not exist for a project without Knowledge - so the client's
       * `currentProjectAtom` would otherwise carry a set computed before the
       * switch moved. `canInProject` answers `false` for a permission it does
       * not hold, so the Folios entry never came back until the next
       * navigation. `settings-features.spec.ts` is what says so.
       */
      response: projectResourceSchema.extend({
        permissions: z.array(z.text()),
        rank: z.object({ key: z.text(), name: z.text() }).optional(),
      }),
    },
    handler: async ({ params, body, user }) => {
      const project = this.security.projects;
      const existing = await this.security.capabilities.findOne({
        where: {
          projectId: { eq: params.projectId },
          key: { eq: params.key },
        },
      });

      if (!body.enabled) {
        if (existing) {
          // A module may refuse, before the row goes (#Q3280).
          await this.capabilityGuards.assertCanTurnOff(
            params.projectId,
            params.key,
          );
          await this.security.capabilities.deleteById(existing.id);
        }
      } else {
        // Strict: an unknown option key is refused rather than dropped. The
        // read path stays lax on purpose - see `CapabilityRegistry`.
        const unknown = this.registry.unknownOptionsOf(
          params.key,
          body.options,
        );
        if (unknown.length > 0) {
          // A refusal naming the key, never the ZodError's 500 (#Q4194).
          throw new BadRequestError(
            `options: unknown option ${unknown.map((it) => `"${it}"`).join(", ")} for ${params.key}`,
          );
        }
        const options = this.registry.strictOptionsOf(params.key, body.options);

        if (existing) {
          existing.options = options;
          await this.security.capabilities.save(existing);
        } else {
          await this.security.capabilities.create({
            projectId: params.projectId,
            key: params.key,
            options,
          });
          // Off to on: what the module does then (#E161, Chat's `general`).
          await this.capabilityHooks.enabled(
            params.projectId,
            params.key,
            user.id,
          );
        }
      }

      // Drop any cached rows on sibling replicas over pub/sub and clear this
      // request's memo before recomputing permissions (#Q5631).
      this.security.invalidateCapabilityMemo(params.projectId);
      await this.cacheSync.broadcastTableInvalidation(
        this.security.capabilities.tableName,
      );

      const row = await project.getOne({
        where: { id: { eq: params.projectId } },
      });

      // `capability`, not `update`: the Activity feed's "what" filter is the
      // action column, and a member looking for when Support was turned off
      // must not have to read every rename to find it. `metadata` carries the
      // key and the new state, which is what the row's details column prints.
      await this.audits.project.logSuccess("capability", {
        ...this.audits.actor(user),
        ...this.audits.scope(params.projectId),
        resourceType: "project",
        resourceId: String(params.projectId),
        description: row.title,
        metadata: { capability: params.key, enabled: body.enabled },
      });

      // Read back rather than assembling from what was just written: the row
      // that exists is the answer, and the repository has already invalidated
      // its table so this is not the stale copy.
      const rows = await this.security.capabilities.findMany({
        where: { projectId: { eq: params.projectId } },
      });

      // Recomputed AFTER the write, from the rows that now exist. That is the
      // whole point: the set is a function of the capability set, and this is
      // the request that just changed it.
      const membership = await this.security.members.findOne({
        where: {
          organizationId: { eq: row.organizationId! },
          userId: { eq: user.id },
        },
      });

      return {
        ...this.projectMapper.toResource(row, rows),
        ...(await this.projectPermissions.of(
          params.projectId,
          user,
          membership,
        )),
      };
    },
  });
}
