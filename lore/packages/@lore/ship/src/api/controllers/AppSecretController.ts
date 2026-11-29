import { $ownsProject } from "@lore/core/api";
import { $inject, z } from "alepha";
import { $repository } from "alepha/orm";
import {
  $action,
  BadRequestError,
  NotFoundError,
  okSchema,
} from "alepha/server";

import { appInstances } from "../entities/appInstances.ts";
import type { AppSecret } from "../entities/appSecrets.ts";
import { appSecretResourceSchema } from "../schemas/appSecretResourceSchema.ts";
import { declaredEnvKeySchema } from "../schemas/declaredEnvKeySchema.ts";
import { setAppSecretBodySchema } from "../schemas/setAppSecretBodySchema.ts";
import { AppSecretService } from "../services/AppSecretService.ts";

/**
 * The Environment tab's endpoints: what one deployed copy runs with.
 *
 * ## ⚠️ No response on this controller carries a value
 *
 * Not for a member, not for the owner, not on the way back out of a write. The
 * response schema is {@link appSecretResourceSchema}, a `pick` allowlist over
 * the row, so a column added to `app_secrets` cannot ride along by being
 * forgotten - and `valueSealed` is not in it.
 *
 * That is the property the whole quest turns on. A `type="password"` input is a
 * rendering hint: it still sends the real value to the client on every edit, so
 * the control has to be that the server never says it.
 *
 * ## The read/write split, and why the read is not owner-only
 *
 * Reads take `app:read`, like every other read on this page; writes take
 * `deploy:manage` and additionally the `ship.deploy` capability. A variable is
 * part of what a deploy ships, so the act of setting one is the act of
 * deploying rather than of renaming an app. A member learns which
 * variables exist and four characters of the long ones, which is the same order
 * of exposure as the deploy log and the artifact list they can already read -
 * and the alternative, gating the read on `deploy:manage` too, would leave the
 * tab answering 403 to everyone it is shown to with nothing on screen saying
 * why.
 *
 * ⚠️ Reads do NOT take the capability, for the reason `DeployController`'s do
 * not: disabling a capability hides it and never deletes anything, so a project
 * that turns `deploy` off must get its list back untouched when it returns.
 */
export class AppSecretController {
  protected readonly secrets = $inject(AppSecretService);
  protected readonly instances = $repository(appInstances);

  /**
   * Declared above the actions: a `use: [...]` entry reading another field is a
   * field initializer, so a gate declared below its first use is `undefined` at
   * construction time.
   */
  protected writeGate = () =>
    $ownsProject({
      param: "projectId",
      requires: "deploy:manage",
      capability: { key: "ship", option: "deploy" },
    });

  protected ownsProject = () =>
    $ownsProject({ param: "projectId", requires: "app:read" });

  listAppSecrets = $action({
    use: [this.ownsProject()],
    method: "GET",
    path: "/projects/:projectId/apps/:instanceId/secrets",
    description:
      "What this deployed copy runs with, and what its app declares. A variable's value, never a secret's.",
    schema: {
      params: z.object({ projectId: z.integer(), instanceId: z.uuid() }),
      response: z.object({
        items: z.array(appSecretResourceSchema),
        /**
         * Every key the app's build declares, which is what the add form
         * autocompletes from (#Q2467).
         */
        declared: z.array(declaredEnvKeySchema),
        /**
         * The names this copy refuses, so an import can flag them before it
         * sends (#Q2468). The writes still refuse them on their own.
         */
        reserved: z.array(z.string()),
        /**
         * The database this copy runs on (#Q3509): D1, or Postgres with its
         * host and database, never the password. Absent on a Bay copy.
         */
        database: z
          .object({
            kind: z.enum(["d1", "postgres"]),
            place: z.text({ size: "long" }).optional(),
          })
          .optional(),
      }),
    },
    handler: async ({ params }) => {
      await this.assertInstance(params.projectId, params.instanceId);
      const [rows, declared, reserved, database] = await Promise.all([
        this.secrets.list(params.instanceId),
        this.secrets.declared(params.instanceId),
        this.secrets.reservedKeys(params.instanceId),
        this.secrets.databaseOf(params.instanceId),
      ]);
      return {
        items: rows.map((row) => this.resource(row)),
        declared,
        reserved,
        database,
      };
    },
  });

  setAppSecret = $action({
    use: [this.writeGate()],
    method: "PUT",
    path: "/projects/:projectId/apps/:instanceId/secrets",
    description: "Set one variable, replacing whatever was there.",
    schema: {
      params: z.object({ projectId: z.integer(), instanceId: z.uuid() }),
      body: setAppSecretBodySchema,
      response: appSecretResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      await this.assertInstance(params.projectId, params.instanceId);
      const row = await this.secrets.set({
        instanceId: params.instanceId,
        key: body.key,
        value: body.value,
        updatedBy: user?.id,
        // A refused name answers as a field refusal, so the dialog shows it
        // under the name rather than in a toast.
        keyPath: "/key",
      });
      return this.resource(row);
    },
  });

  importAppSecrets = $action({
    use: [this.writeGate()],
    method: "POST",
    path: "/projects/:projectId/apps/:instanceId/secrets/import",
    description:
      "Set several variables at once, as a parsed .env. All or nothing: one refused name refuses the whole import.",
    schema: {
      params: z.object({ projectId: z.integer(), instanceId: z.uuid() }),
      body: z.object({
        entries: z
          .array(
            z.object({
              key: z.string().min(1).max(100),
              value: z.string().min(1).max(AppSecretService.MAX_VALUE_LENGTH),
            }),
          )
          .min(1)
          .max(AppSecretService.MAX_KEYS),
      }),
      response: z.object({ items: z.array(appSecretResourceSchema) }),
    },
    handler: async ({ params, body, user }) => {
      await this.assertInstance(params.projectId, params.instanceId);
      const rows = await this.secrets.setMany({
        instanceId: params.instanceId,
        entries: body.entries,
        updatedBy: user?.id,
      });
      return { items: rows.map((row) => this.resource(row)) };
    },
  });

  deleteAppSecret = $action({
    use: [this.writeGate()],
    method: "DELETE",
    path: "/projects/:projectId/apps/:instanceId/secrets/:key",
    description: "Remove one variable.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        instanceId: z.uuid(),
        key: z.string().min(1).max(100),
      }),
      response: okSchema,
    },
    handler: async ({ params }) => {
      await this.assertInstance(params.projectId, params.instanceId);
      // A managed row goes with the control that wrote it (#Q4596): deleting
      // the persona key here would leave the mode on and every ticket refused.
      if (AppSecretService.managed(params.key)) {
        throw new BadRequestError(
          `${params.key.toUpperCase()} is managed by Lore: turn off the setting that writes it, on the copy's Settings tab, rather than deleting it here.`,
        );
      }
      const removed = await this.secrets.remove(params.instanceId, params.key);
      if (!removed) {
        throw new NotFoundError(
          `No variable named ${params.key} on this copy.`,
        );
      }
      return { ok: true };
    },
  });

  /**
   * The row as a read path may show it: a variable's value, a secret's prefix.
   */
  protected resource(row: AppSecret) {
    return {
      id: row.id,
      key: row.key,
      value: row.value ?? undefined,
      valuePrefix: row.valuePrefix,
      updatedAt: row.updatedAt,
      updatedBy: row.updatedBy,
      kind: row.value == null ? ("secret" as const) : ("variable" as const),
      ...(AppSecretService.managed(row.key) ? { managed: true } : {}),
    };
  }

  /**
   * That this instance belongs to the gated project.
   *
   * ⚠️ The cross-project guard, and it is not redundant with `$ownsProject`:
   * that gate proves the caller owns `:projectId`, and `:instanceId` is a
   * second, unrelated identifier from the same request. Without this, an owner
   * of any project could read or write another project's secret set by pairing
   * their own project id with somebody else's instance id. The same hole
   * `InsightsController`'s `?sigilId=` check closes.
   */
  protected async assertInstance(
    projectId: number,
    instanceId: string,
  ): Promise<void> {
    const instance = await this.instances.findOne({
      where: { id: { eq: instanceId }, projectId: { eq: projectId } },
    });
    if (!instance) {
      throw new NotFoundError("No such deployed copy in this project.");
    }
  }
}
