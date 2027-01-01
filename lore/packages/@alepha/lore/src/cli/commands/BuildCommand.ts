import type { BuildReportController } from "@lore/core/api";
import { $inject, z } from "alepha";
import { $command } from "alepha/command";
import { $logger } from "alepha/logger";
import { $client } from "alepha/server/links";

import { $projectFlag } from "../schemas/projectFlag.ts";
import { BuildReportReader } from "../services/BuildReportReader.ts";
import { GitContextService } from "../services/GitContextService.ts";
import { LoreClientService } from "../services/LoreClientService.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";

/**
 * `lore build push` (#Q6817): sends what `alepha verify --report` measured,
 * the durations and the sizes, and no list of files.
 *
 * As `QualityCommand`, whose notes hold here: the controller is a type only,
 * and a push that cannot happen exits non-zero.
 */
export class BuildCommand {
  protected readonly log = $logger();
  protected readonly client = $inject(LoreClientService);
  protected readonly reader = $inject(BuildReportReader);
  protected readonly git = $inject(GitContextService);
  protected readonly projects = $inject(LoreProjectResolver);
  protected readonly api = $client<BuildReportController>(this.client.scope());

  public readonly push = $command({
    name: "push",
    description:
      "Push the step durations and build sizes of the last `alepha verify --report` into a Lore project",
    use: [
      $projectFlag(
        "Lore project slug, overriding LORE_PROJECT for this invocation",
      ),
    ],
    flags: z.object({
      branch: z
        .text({
          description:
            "The branch the report is filed under, instead of the checked-out one: two products of one project on one branch push under two labels, or the second push of a day replaces the first",
        })
        .optional(),
      machine: z
        .text({
          description:
            "The machine the run ran on, instead of its processor and cores. Ignored in a Lore job, whose machine Lore knows",
        })
        .optional(),
    }),
    handler: async ({ flags, root }) => {
      const project = this.client.resolveProject(flags.project);
      const report = await this.reader.read(root);
      const [projectId, git] = await Promise.all([
        this.projects.resolve(project),
        this.git.resolve(root),
      ]);
      const branch = flags.branch || git.branch;

      const stored = await this.api.pushBuildReport({
        params: { projectId },
        body: {
          commitSha: git.commitSha,
          branch,
          machine: (flags.machine || this.reader.machine()).slice(0, 200),
          durationMs: report.durationMs,
          steps: report.steps.map((it) => ({
            ...it,
            name: it.name.slice(0, 200),
          })),
          apps: report.apps.map((it) => ({
            ...it,
            ...(it.build && { build: it.build.slice(0, 200) }),
          })),
        },
      });

      this.log.info(
        `Pushed ${report.steps.length} step(s) and ${report.apps.length} build(s) to ${project}`,
        { commitSha: git.commitSha, branch, machine: stored.machine },
      );
    },
  });

  public readonly build = $command({
    name: "build",
    description: "Step durations and build sizes",
    children: [this.push],
    handler: async ({ help }) => {
      help();
    },
  });
}
