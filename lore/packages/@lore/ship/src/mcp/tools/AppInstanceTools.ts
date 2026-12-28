import { JobKeyService } from "@lore/core/api";
import { ProjectTools } from "@lore/core/mcp";
import { $inject } from "alepha";
import { $tool } from "alepha/mcp";

import { AppController } from "../../api/controllers/AppController.ts";
import { appMoveResultSchema } from "../../api/schemas/appMoveResultSchema.ts";
import {
  appInstanceCreateParamsSchema,
  appInstanceCreateResultSchema,
  appInstanceDeleteParamsSchema,
  appInstanceDeleteResultSchema,
  appInstanceGetParamsSchema,
  appInstanceGetResultSchema,
  appInstanceListParamsSchema,
  appInstanceListResultSchema,
  appInstanceUpdateParamsSchema,
  appInstanceUpdateResultSchema,
  appMoveParamsSchema,
} from "../schemas/appInstanceSchemas.ts";

/**
 * MCP tools for app instances — the deployed copies a project tracks.
 *
 * An **instance is `(app, env)`**, both required, both free opaque slugs that
 * nothing parses. `acme` in `production` and `acme` in `east-production` are two
 * instances of one app.
 *
 * ⚠️ **There is no `app_create`, and that absence is the model.** There is no
 * app entity: an app exists because an instance names it and stops existing
 * when the last one goes. A tool that created an app would have to create an
 * instance to do it, which is the same reason the table was never built.
 *
 * Two optional unlocks hang off an instance:
 *
 * - a **sigil** (`sigil_create`) is the key it reports with, and unlocks
 *   Analytics, Vitals and Errors. Removing one destroys that
 *   instance's analytics history.
 * - a **host** (`app_instance_update`) is where it deploys to, and must be
 *   one lent to this project.
 *
 * Reads are open to any project member; creating, updating and deleting need
 * `app:manage`, enforced in `AppController` rather than restated here.
 */
export class AppInstanceTools {
  protected readonly apps = $inject(AppController);
  protected readonly projects = $inject(ProjectTools);
  protected readonly jobKeys = $inject(JobKeyService);

  app_instance_list = $tool({
    title: "List app instances",
    description:
      "Every deployed copy this project tracks, one row per `(app, env)` pair, with what each has unlocked: a `sigil` (the key it reports with) and an `host` (where it deploys to), each absent when it has none. Also returns `apps`, the distinct app names — offer one of those before inventing a new name, because there is no app entity and `acem` beside `acme` is silently a second app.",
    annotations: { readOnlyHint: true },
    schema: {
      params: appInstanceListParamsSchema,
      result: appInstanceListResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );
      const res = await this.apps.listApps({ params: { projectId } });
      return { instances: res.items, apps: res.apps };
    },
  });

  app_instance_get = $tool({
    title: "Read one app instance",
    description:
      "One deployed copy by its pair, with its unlocks. Answers 404 for a pair this project does not have, which is also the answer for a pair another project has: an instance is only ever reachable from the project that owns it.",
    annotations: { readOnlyHint: true },
    schema: {
      params: appInstanceGetParamsSchema,
      result: appInstanceGetResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );
      const instance = await this.apps.getApp({
        params: { projectId, app: params.app, env: params.env },
      });
      if (!params.revealSiteGate) return instance;
      const gate = await this.apps.getAppProtection({
        params: { projectId, app: params.app, env: params.env },
      });
      await this.jobKeys.answersCredential(gate.password);
      return gate.protected && gate.password
        ? {
            ...instance,
            siteGateCredential: {
              username: gate.username ?? "",
              password: gate.password,
            },
          }
        : instance;
    },
  });

  app_instance_create = $tool({
    title: "Create an app instance",
    description:
      "Track a deployed copy: you name the app and which copy it is, and nothing is minted. ⚠️ Both are required and neither defaults — omitting the environment on an app that already has a `production` would either collide or silently make a second copy. The key it reports with is `sigil_create`, added afterwards and optional: an instance without one is not broken, it is a copy nobody wired telemetry into. Needs `app:manage`. There is deliberately no `app_create`: an app exists because an instance names it.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: appInstanceCreateParamsSchema,
      result: appInstanceCreateResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );
      return await this.apps.createApp({
        params: { projectId },
        body: {
          app: params.app,
          env: params.env,
          ...(params.url === undefined ? {} : { url: params.url }),
          ...(params.ephemeral === undefined
            ? {}
            : { ephemeral: params.ephemeral }),
        },
      });
    },
  });

  app_instance_update = $tool({
    title: "Update an app instance",
    description:
      'Rename either half, pin the address, point the copy at a host, set who may sign in as its personas (`personaMode`), make it follow a tag (`followTag`: a new build pushed under it is deployed here, `null` stops), or protect the copy behind HTTP basic auth (`siteGate`: Lore redeploys the copy on its own about a minute after the change, or with its first deploy for a copy never deployed; `siteGate: true` with no password generates a new one, so it also rotates it). Every field is optional and an omitted one is left alone; `url: ""` clears the pinned address and `hostId: null` (or `accountId: null`, `machineId: null`) clears the deploy target. ⚠️ Both names are the URL, so renaming either MOVES the page, but not the deployed key, which carries the project slug and not these names, so nothing has to be redeployed or rotated. The host must be one lent to this project; an account (`accountId`, exclusive with `hostId`) must serve `deploy` here; a machine (`machineId`, exclusive with both) must be lent to this project. Needs `app:manage`.',
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: appInstanceUpdateParamsSchema,
      result: appInstanceUpdateResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );
      // The other changes first: one refused leaves the gate as it was,
      // rather than on with a generated password nobody was shown.
      const updated = await this.apps.updateApp({
        params: { projectId, app: params.app, env: params.env },
        body: {
          ...(params.newApp === undefined ? {} : { app: params.newApp }),
          ...(params.newEnv === undefined ? {} : { env: params.newEnv }),
          ...(params.url === undefined ? {} : { url: params.url }),
          ...(params.accountId === undefined
            ? {}
            : { accountId: params.accountId }),
          ...(params.machineId === undefined
            ? {}
            : { machineId: params.machineId }),
          ...(params.personaMode === undefined
            ? {}
            : { personaMode: params.personaMode }),
          ...(params.confirmProduction === undefined
            ? {}
            : { confirmProduction: params.confirmProduction }),
          ...(params.followTag === undefined
            ? {}
            : { followTag: params.followTag }),
        },
      });
      // The pair as it is now: a rename above moved it.
      const pair = { projectId, app: updated.app, env: updated.env };
      let siteGateCredential:
        | { username: string; password: string }
        | undefined;
      if (params.siteGate === true) {
        const made = await this.apps.protectApp({
          params: pair,
          body: {
            ...(params.siteGateUsername === undefined
              ? {}
              : { username: params.siteGateUsername }),
            ...(params.siteGatePassword === undefined
              ? {}
              : { password: params.siteGatePassword }),
          },
        });
        await this.jobKeys.answersCredential(made.password);
        siteGateCredential = {
          username: made.username,
          password: made.password,
        };
      } else if (params.siteGate === false) {
        await this.apps.unprotectApp({ params: pair });
      }
      if (params.siteGate !== undefined) {
        const read = await this.apps.getApp({ params: pair });
        return siteGateCredential ? { ...read, siteGateCredential } : read;
      }
      return updated;
    },
  });

  app_move = $tool({
    title: "Move an app",
    description:
      "Give an app of this project, with every copy of it, to another project. Nothing is redeployed: the copies keep their address, deployed name, secrets and sigil, and their analytics, errors, builds, deploys and monitors go with them. Refused while a copy is being deployed, belongs to a stack or lets personas sign in, while the target has an app of that name, and until the machine or account it deploys to is lent to the target. Needs app:manage, sigil:manage and deploy:manage in both projects.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: appMoveParamsSchema,
      result: appMoveResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );
      const targetId = /^\d+$/.test(params.to)
        ? await this.projects.resolveProjectId(Number(params.to), undefined)
        : await this.projects.resolveProjectId(undefined, params.to);
      return await this.apps.moveApp({
        params: { projectId, app: params.app },
        body: { projectId: targetId },
      });
    },
  });

  app_instance_delete = $tool({
    title: "Delete an app instance",
    description:
      "⚠️ Removes the deployed copy AND its sigil, and with that sigil everything it ever reported: page views, web vitals, unique visitors and its error budget. Errors already filed are kept. ⚠️ It undeploys nothing: what goes is Lore's record of the copy, and it is refused while the copy still holds resources Lore created or still runs on its machine (remove it first with `lore apps destroy`). To revoke a leaked token without losing the history, use `sigil_rotate`; to remove the credential and keep the copy, use `sigil_delete`. Needs `app:manage`.",
    annotations: { readOnlyHint: false, destructiveHint: true },
    schema: {
      params: appInstanceDeleteParamsSchema,
      result: appInstanceDeleteResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );
      return await this.apps.deleteApp({
        params: { projectId, app: params.app, env: params.env },
        // Never `forget`: an agent deleting a copy is told to destroy its
        // resources first, like every other caller.
        body: {},
      });
    },
  });
}
