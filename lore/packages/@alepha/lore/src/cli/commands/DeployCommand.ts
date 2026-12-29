import type { AppController, DeployController } from "@lore/ship/api";
import { $inject, z } from "alepha";
import { $command, UsageError } from "alepha/command";
import { $client } from "alepha/server/links";

import { $projectFlag } from "../schemas/projectFlag.ts";
import { GitContextService } from "../services/GitContextService.ts";
import { LoreClientService } from "../services/LoreClientService.ts";
import { LoreOutput } from "../services/LoreOutput.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";

/**
 * `lore deploy status`, `lore deploy rollback` and `lore deploy record`: read
 * a run, take it back, and tell Lore of a deploy it did not run.
 *
 * ```bash
 * lore deploy status --app acme --env production -p alepha
 * lore deploy rollback --deployment 0190... -p alepha
 * lore deploy record --env production -p alepha
 * ```
 *
 * Children of `lore deploy`, which keeps its own handler: `CliProvider` walks
 * into a child only when the next word names one, so a bare `lore deploy
 * --env staging` still deploys.
 *
 * ⚠️ A rollback changes the code and not the database. With migrations landed
 * since that run, both paths refuse without `--acknowledge-migrations`.
 *
 * ⚠️ Never re-exported from `index.ts`: the controller types come from the
 * private `lore` workspace.
 */
export class DeployCommand {
  protected readonly client = $inject(LoreClientService);
  protected readonly projects = $inject(LoreProjectResolver);
  protected readonly render = $inject(LoreOutput);
  protected readonly git = $inject(GitContextService);

  /**
   * ⚠️ Declared after `client`: a field initializer reading a field declared
   * below it sees `undefined`.
   */
  protected readonly deployApi = $client<DeployController>(this.client.scope());
  protected readonly appApi = $client<AppController>(this.client.scope());

  /**
   * How much of a run's log `status` prints, the bound `deploy_status` keeps.
   */
  protected static readonly LOG_TAIL = 40;

  public readonly status = $command({
    name: "status",
    description:
      "Where a run got to and the tail of its log: by --deployment, or a copy's newest by --app and --env",
    use: [$projectFlag()],
    flags: z.object({
      deployment: z.uuid().describe("The run's id.").optional(),
      app: z.text({ description: "Instead of a run: which app." }).optional(),
      env: z
        .text({ aliases: ["e"], description: "Which copy of it." })
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);

      const run = flags.deployment
        ? await this.deployApi.getDeployment({
            params: { projectId, deploymentId: flags.deployment },
          })
        : await this.newestRun(projectId, flags.app, flags.env);

      if (flags.output === "json") {
        this.render.json(print, run);
        return;
      }

      const log = ((run.log ?? []) as Array<{ text: string }>)
        .slice(-DeployCommand.LOG_TAIL)
        .map((line) => line.text);
      this.render.entity(print, {
        fields: [
          ["Deployment", String(run.id)],
          ["App", String(run.app)],
          ["Tag", String(run.tag)],
          ["Status", String(run.status)],
          ["Url", run.url ? String(run.url) : undefined],
          ["Error", run.error ? String(run.error) : undefined],
          ["Created", String(run.createdAt)],
        ],
        sections: log.length ? [{ title: "Log", lines: log }] : [],
      });
    },
  });

  public readonly rollback = $command({
    name: "rollback",
    description:
      "Point a copy back at something it ran before: the code, never the database",
    use: [$projectFlag()],
    flags: z.object({
      deployment: z.uuid().describe("The successful run to go back to."),
      "acknowledge-migrations": z
        .boolean()
        .describe(
          "Required when migrations landed since that run: the old build will run against the current schema.",
        )
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);
      const deploymentId = flags.deployment;
      const acknowledged = flags["acknowledge-migrations"];

      const plan = (await this.deployApi.planDeploymentRollback({
        params: { projectId, deploymentId },
      })) as Record<string, any>;

      if (plan.path === "version") {
        await this.deployApi.rollbackDeployment({
          params: { projectId, deploymentId },
          body: { acknowledgeMigrations: acknowledged },
        });
        this.render.written(
          print,
          flags.output,
          { path: "version" },
          `Rolled back to ${deploymentId}, on the version Cloudflare still holds`,
        );
        return;
      }

      // ⚠️ Redeploying the build goes through `startDeploy`, which knows
      // nothing about rollback, so the migration check is made here or this
      // path would skip it. The fast path is checked by the server.
      // `warning` is the server's sentence (#Q3542): from the schema check
      // when Lore could make one, from the migration count otherwise. A
      // Lore older than that sends only the count; a current one with a
      // count and no warning has a schema check that found it safe.
      const migrations = Number(plan.migrationsSince ?? 0);
      const warning =
        typeof plan.warning === "string"
          ? plan.warning
          : plan.schema || migrations === 0
            ? undefined
            : `${migrations} migration(s) have been applied since that build shipped. A rollback changes the code and not the database, so it would run against the current schema.`;
      if (warning && !acknowledged) {
        throw new UsageError(
          `${warning} Pass --acknowledge-migrations to proceed.`,
        );
      }

      const deployment = plan.deployment as Record<string, any>;
      await this.deployApi.startDeploy({
        params: { projectId, instanceId: String(deployment.instanceId) },
        body: { tag: String(deployment.tag) },
      });
      this.render.written(
        print,
        flags.output,
        { path: "artifact", reason: plan.reason },
        `Redeploying ${deployment.tag}, the stored build of ${deploymentId}. Follow it with lore deploy status`,
      );
    },
  });

  /**
   * For a copy that ships some other way (a script, another CI): run last,
   * once the new version answers, so a deploy that failed records nothing.
   */
  public readonly record = $command({
    name: "record",
    description:
      "Record that a copy Lore does not deploy now runs a pushed build: run it once the new version answers",
    use: [$projectFlag()],
    flags: z.object({
      env: z.text({ aliases: ["e"], description: "Which copy was deployed." }),
      app: z
        .text({
          description:
            "Which app. Defaults to the slugified `name` from package.json.",
        })
        .optional(),
      tag: z
        .text({
          aliases: ["t"],
          description:
            "The stored build it runs, pushed with lore artifacts push. Defaults to `latest`.",
        })
        .optional(),
      commit: z
        .text({
          description:
            "The full sha of the commit deployed. Defaults to the one checked out here. Refused when the stored build comes from another.",
        })
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, root, print }) => {
      const { projectId } = await this.projects.named(flags.project);
      const app = await this.projects.resolveApp(flags.app, root);
      const commitSha =
        flags.commit ?? (await this.git.resolve(root)).commitSha;
      if (!commitSha) {
        throw new UsageError(
          "No commit to record: run this in the repository, or pass --commit.",
        );
      }
      const instance = await this.appApi.getApp({
        params: { projectId, app, env: flags.env },
      });
      const result = await this.deployApi.recordDeployment({
        params: { projectId, instanceId: instance.id },
        body: { commitSha, tag: flags.tag ?? "latest" },
      });
      this.render.written(
        print,
        flags.output,
        result,
        `Recorded ${app}/${flags.env} on ${commitSha.slice(0, 12)}`,
      );
    },
  });

  /**
   * The newest run of a copy both halves of which were named.
   */
  protected async newestRun(
    projectId: number,
    app: string | undefined,
    env: string | undefined,
  ): Promise<Record<string, any>> {
    if (!app || !env) {
      throw new UsageError("Pass --deployment, or both --app and --env.");
    }
    const instance = await this.appApi.getApp({
      params: { projectId, app, env },
    });
    const { items } = await this.deployApi.listDeployments({
      params: { projectId, instanceId: instance.id },
    });
    const [newest] = items as Array<Record<string, any>>;
    if (!newest) {
      throw new UsageError(
        `${app}/${env} has never been deployed, so there is no run to read.`,
      );
    }
    return newest;
  }
}
