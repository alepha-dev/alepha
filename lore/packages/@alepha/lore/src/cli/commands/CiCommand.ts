import { readFile } from "node:fs/promises";

import type {
  CiPipelineController,
  CiPipelineCreate,
  CiPipelineUpdate,
  CiRunController,
  CiSecretController,
  GitRepositoryController,
} from "@lore/build/api";
import { $inject, AlephaError, z } from "alepha";
import { $command, UsageError } from "alepha/command";
import { DateTimeProvider } from "alepha/datetime";
import { $client } from "alepha/server/links";

import { LoreClientService } from "../services/LoreClientService.ts";
import { LoreOutput } from "../services/LoreOutput.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";
import {
  type LoreRefusalContext,
  LoreRefusals,
} from "../services/LoreRefusals.ts";
import { LoreSecretInput } from "../services/LoreSecretInput.ts";

/**
 * Lore CI from the shell (#E231, #Q5509): 1:1 with the `ci_*` MCP tools
 * (`lore ci pipelines|runs|run|logs|dispatch|cancel|rerun`), plus CLI-only
 * `lore ci pipeline create|update|delete` and `lore ci secret set|list|delete`
 * using hidden terminal/stdin input (`LoreSecretInput`).
 */
export class CiCommand {
  protected readonly client = $inject(LoreClientService);
  protected readonly projects = $inject(LoreProjectResolver);
  protected readonly refusals = $inject(LoreRefusals);
  protected readonly render = $inject(LoreOutput);
  protected readonly secretInput = $inject(LoreSecretInput);
  protected readonly dt = $inject(DateTimeProvider);

  protected readonly repos = $client<GitRepositoryController>(
    this.client.scope(),
  );
  protected readonly pipelinesApi = $client<CiPipelineController>(
    this.client.scope(),
  );
  protected readonly runsApi = $client<CiRunController>(this.client.scope());
  protected readonly secretsApi = $client<CiSecretController>(
    this.client.scope(),
  );

  protected static readonly RUN_EVENTS = [
    "pull_request",
    "push",
    "tag",
    "dispatch",
    "child",
  ] as const;

  protected static readonly RUN_STATUSES = [
    "queued",
    "running",
    "succeeded",
    "failed",
    "cancelled",
  ] as const;

  protected static readonly TARGET_FLAGS = {
    project: z
      .text({
        aliases: ["p"],
        description: "The project, by slug or id. Defaults to LORE_PROJECT.",
      })
      .optional(),
    repo: z
      .text({
        description:
          "The repository slug. Defaults to the project's Lore Git repository.",
      })
      .optional(),
  };

  protected async resolveTarget(
    flags: { project?: string; repo?: string },
    fn: (target: { projectId: number; slug: string }) => Promise<void>,
  ): Promise<void> {
    const context: LoreRefusalContext = {};
    await this.refusals.guard(context, async () => {
      const { project, projectId } = await this.projects.named(
        flags.project,
        context,
      );
      context.project = project;
      if (flags.repo) {
        await fn({ projectId, slug: flags.repo });
        return;
      }
      const { repositories } = await this.repos.listGitRepositories({
        params: { projectId },
        query: {},
      });
      const found =
        repositories.find((it) => {
          try {
            return new URL(it.cloneUrl).pathname === `/${it.slug}.git`;
          } catch {
            return false;
          }
        }) ?? (repositories.length === 1 ? repositories[0] : undefined);
      if (!found) {
        throw new AlephaError(
          repositories.length === 0
            ? "This project has no repository yet."
            : `Name the repository with --repo: ${repositories.map((it) => it.slug).join(", ")}.`,
        );
      }
      await fn({ projectId, slug: found.slug });
    });
  }

  protected parseInputs(
    raw: string | undefined,
  ): Record<string, string | boolean> | undefined {
    if (!raw) return undefined;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, string | boolean>;
      }
    } catch {
      // Fall through to comma-separated key=value pairs.
    }
    const out: Record<string, string | boolean> = {};
    for (const part of raw.split(",")) {
      const eq = part.indexOf("=");
      if (eq <= 0) {
        throw new UsageError(
          `Invalid --inputs entry "${part}": expected JSON object or key=value pairs`,
        );
      }
      const key = part.slice(0, eq).trim();
      const val = part.slice(eq + 1).trim();
      if (val === "true") out[key] = true;
      else if (val === "false") out[key] = false;
      else out[key] = val;
    }
    return out;
  }

  // ---- 1:1 MCP parity commands ------------------------------------------

  protected readonly pipelines = $command({
    name: "pipelines",
    description: "List DB-defined CI pipelines for a repository",
    flags: z.object({
      ...CiCommand.TARGET_FLAGS,
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print }) => {
      await this.resolveTarget(flags, async (target) => {
        const res = await this.pipelinesApi.listCiPipelines({ params: target });
        if (flags.output === "json") {
          this.render.json(print, res);
          return;
        }
        this.render.list(
          print,
          res.pipelines.map((p) => ({
            handle: p.slug,
            title: p.name,
            fields: [p.enabled ? "enabled" : "disabled"],
          })),
          undefined,
          "No CI pipelines configured.",
        );
      });
    },
  });

  protected readonly runs = $command({
    name: "runs",
    description: "List recent CI runs for a repository",
    flags: z.object({
      ...CiCommand.TARGET_FLAGS,
      pipeline: z.text({ description: "Filter by pipeline slug" }).optional(),
      ref: z.text({ description: "Filter by branch or tag ref" }).optional(),
      event: z
        .enum(CiCommand.RUN_EVENTS)
        .describe("Filter by trigger event")
        .optional(),
      status: z
        .enum(CiCommand.RUN_STATUSES)
        .describe("Filter by run status")
        .optional(),
      limit: z.integer().describe("Maximum runs to show").optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print }) => {
      await this.resolveTarget(flags, async (target) => {
        const res = await this.runsApi.listCiRuns({
          params: target,
          query: {
            ...(flags.pipeline ? { pipeline: flags.pipeline } : {}),
            ...(flags.ref ? { ref: flags.ref } : {}),
            ...(flags.event ? { event: flags.event } : {}),
            ...(flags.status ? { status: flags.status } : {}),
            ...(flags.limit !== undefined ? { limit: flags.limit } : {}),
          },
        });
        if (flags.output === "json") {
          this.render.json(print, res);
          return;
        }
        this.render.list(
          print,
          res.runs.map((r) => ({
            handle: `#${r.runNumber}`,
            title: `${r.pipelineName} (${r.status})`,
            fields: [r.event, `${r.ref}@${r.sha.slice(0, 7)}`],
          })),
          undefined,
          "No CI runs found.",
        );
      });
    },
  });

  protected readonly run = $command({
    name: "run",
    description: "Show a CI run, its DAG jobs, and step summaries",
    args: z.text({ title: "run", description: "Run UUID or #runNumber" }),
    flags: z.object({
      ...CiCommand.TARGET_FLAGS,
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      await this.resolveTarget(flags, async (target) => {
        const detail = await this.runsApi.getCiRun({
          params: { ...target, runRef: args.trim() },
        });
        if (flags.output === "json") {
          this.render.json(print, detail);
          return;
        }
        this.render.entity(print, {
          fields: [
            ["Run", `#${detail.runNumber} ${detail.pipelineName}`],
            ["Status", detail.status],
            ["Event", detail.event],
            ["Ref", `${detail.ref} @ ${detail.sha.slice(0, 7)}`],
          ],
          sections: [
            {
              title: "Jobs",
              lines: detail.jobs.map(
                (job) =>
                  `${job.jobKey}  ${job.status}  ${job.machineSlug ?? "-"}  id=${job.id}`,
              ),
            },
          ],
        });
      });
    },
  });

  protected readonly logs = $command({
    name: "logs",
    description: "Show logs for a CI job",
    args: z.text({ title: "job", description: "CI job UUID" }),
    flags: z.object({
      ...CiCommand.TARGET_FLAGS,
      step: z
        .text({ description: "Filter to a step by name or 0-based index" })
        .optional(),
      tail: z.integer().describe("Show only the last N lines").optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      await this.resolveTarget(flags, async (target) => {
        const res = await this.runsApi.getCiJobLogs({
          params: { ...target, jobId: args.trim() },
          query: {},
        });
        let lines = res.stdout.split(/\r?\n/);
        if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
        if (flags.step) {
          const needle = flags.step.trim().toLowerCase();
          const filtered: string[] = [];
          let active = false;
          for (const line of lines) {
            const start = /^::group::(\d+):(.*)$/.exec(line);
            if (start) {
              active =
                start[1] === needle ||
                (start[2] ?? "").toLowerCase().includes(needle);
              if (active) filtered.push(line);
              continue;
            }
            if (line.startsWith("::endgroup::")) {
              if (active) filtered.push(line);
              active = false;
              continue;
            }
            if (active) filtered.push(line);
          }
          lines = filtered;
        }
        if (flags.tail !== undefined && lines.length > flags.tail) {
          lines = lines.slice(lines.length - flags.tail);
        }
        if (flags.output === "json") {
          this.render.json(print, { ...res, stdout: lines.join("\n") });
        } else {
          print(lines.join("\n"));
        }
      });
    },
  });

  protected readonly dispatch = $command({
    name: "dispatch",
    description: "Manually dispatch a CI pipeline",
    args: z.text({ title: "pipeline", description: "Pipeline slug" }),
    flags: z.object({
      ...CiCommand.TARGET_FLAGS,
      ref: z
        .text({
          description: "Branch or tag ref (defaults to default branch)",
        })
        .optional(),
      inputs: z
        .text({
          description: "Dispatch inputs as JSON object or key=value pairs",
        })
        .optional(),
      wait: z
        .boolean()
        .describe("Wait until the run reaches a terminal status")
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      await this.resolveTarget(flags, async (target) => {
        const parsedInputs = this.parseInputs(flags.inputs);
        let detail = await this.runsApi.dispatchCiPipeline({
          params: { ...target, pipelineSlug: args.trim() },
          body: {
            ...(flags.ref ? { ref: flags.ref } : {}),
            ...(parsedInputs ? { inputs: parsedInputs } : {}),
          },
        });
        if (flags.wait) {
          while (detail.status === "queued" || detail.status === "running") {
            await this.dt.wait([2, "seconds"]);
            detail = await this.runsApi.getCiRun({
              params: { ...target, runRef: detail.id },
            });
          }
        }
        this.render.written(
          print,
          flags.output,
          detail,
          `Dispatched ${detail.pipelineSlug} run #${detail.runNumber} (${detail.status}) id=${detail.id}`,
        );
      });
    },
  });

  protected readonly cancel = $command({
    name: "cancel",
    description: "Cancel a queued or running CI run",
    args: z.text({ title: "run", description: "Run UUID or #runNumber" }),
    flags: z.object({
      ...CiCommand.TARGET_FLAGS,
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      await this.resolveTarget(flags, async (target) => {
        const detail = await this.runsApi.cancelCiRun({
          params: { ...target, runRef: args.trim() },
        });
        this.render.written(
          print,
          flags.output,
          detail,
          `Cancelled run #${detail.runNumber} (${detail.status})`,
        );
      });
    },
  });

  protected readonly rerun = $command({
    name: "rerun",
    description: "Rerun a CI run (all jobs or only failed jobs)",
    args: z.text({ title: "run", description: "Run UUID or #runNumber" }),
    flags: z.object({
      ...CiCommand.TARGET_FLAGS,
      failed: z
        .boolean()
        .describe("Copy succeeded jobs intact and rerun only failed jobs")
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      await this.resolveTarget(flags, async (target) => {
        const detail = await this.runsApi.rerunCiRun({
          params: { ...target, runRef: args.trim() },
          body: { failedOnly: Boolean(flags.failed) },
        });
        this.render.written(
          print,
          flags.output,
          detail,
          `Started rerun #${detail.runNumber} (${detail.status}) id=${detail.id}`,
        );
      });
    },
  });

  // ---- CLI-only pipeline management (`code:admin`) ----------------------

  protected readonly pipelineCreate = $command({
    name: "create",
    description: "Create a DB-defined CI pipeline from a JSON file",
    args: z.text({ title: "pipeline", description: "Pipeline slug" }),
    flags: z.object({
      ...CiCommand.TARGET_FLAGS,
      file: z.text({
        aliases: ["f"],
        description: "Path to JSON pipeline definition file",
      }),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const raw = await readFile(flags.file, "utf8");
      const parsed = JSON.parse(raw) as Omit<CiPipelineCreate, "slug">;
      await this.resolveTarget(flags, async (target) => {
        const created = await this.pipelinesApi.createCiPipeline({
          params: target,
          body: { ...parsed, slug: args.trim() },
        });
        this.render.written(
          print,
          flags.output,
          created,
          `Created CI pipeline ${created.slug} (${created.name})`,
        );
      });
    },
  });

  protected readonly pipelineUpdate = $command({
    name: "update",
    description: "Update a DB-defined CI pipeline",
    args: z.text({ title: "pipeline", description: "Pipeline slug" }),
    flags: z.object({
      ...CiCommand.TARGET_FLAGS,
      file: z
        .text({
          aliases: ["f"],
          description: "Path to JSON pipeline patch file",
        })
        .optional(),
      enable: z.boolean().describe("Enable the pipeline").optional(),
      disable: z.boolean().describe("Disable the pipeline").optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      let body: CiPipelineUpdate = {};
      if (flags.file) {
        body = JSON.parse(
          await readFile(flags.file, "utf8"),
        ) as CiPipelineUpdate;
      }
      if (flags.enable) body.enabled = true;
      if (flags.disable) body.enabled = false;
      await this.resolveTarget(flags, async (target) => {
        const updated = await this.pipelinesApi.updateCiPipeline({
          params: { ...target, pipelineSlug: args.trim() },
          body,
        });
        this.render.written(
          print,
          flags.output,
          updated,
          `Updated CI pipeline ${updated.slug} (${updated.enabled ? "enabled" : "disabled"})`,
        );
      });
    },
  });

  protected readonly pipelineDelete = $command({
    name: "delete",
    description: "Delete a DB-defined CI pipeline",
    args: z.text({ title: "pipeline", description: "Pipeline slug" }),
    flags: z.object({
      ...CiCommand.TARGET_FLAGS,
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      await this.resolveTarget(flags, async (target) => {
        await this.pipelinesApi.deleteCiPipeline({
          params: { ...target, pipelineSlug: args.trim() },
        });
        this.render.written(
          print,
          flags.output,
          { deleted: true, slug: args.trim() },
          `Deleted CI pipeline ${args.trim()}`,
        );
      });
    },
  });

  protected readonly pipeline = $command({
    name: "pipeline",
    description: "Manage DB-defined CI pipelines (code:admin)",
    children: [this.pipelineCreate, this.pipelineUpdate, this.pipelineDelete],
    handler: async ({ help }) => {
      help();
    },
  });

  // ---- CLI-only encrypted secret management (`ci:secrets`) --------------

  protected readonly secretSet = $command({
    name: "set",
    description:
      "Create or update an encrypted CI secret (value read hidden from terminal or stdin)",
    args: z.text({
      title: "name",
      description: "POSIX secret name (e.g. DEPLOY_TOKEN)",
    }),
    flags: z.object({
      project: CiCommand.TARGET_FLAGS.project,
      unprotected: z
        .boolean()
        .describe(
          "Allow this secret on pull request and non-default branch runs (default: protected branches & tags only)",
        )
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const name = args.trim();
      const value = await this.secretInput.read(`Secret value for ${name}: `);
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const { project, projectId } = await this.projects.named(
          flags.project,
          context,
        );
        context.project = project;
        const saved = await this.secretsApi.setCiSecret({
          params: { projectId, name },
          body: {
            value,
            protectedOnly: !flags.unprotected,
          },
        });
        this.render.written(
          print,
          flags.output,
          saved,
          `Saved CI secret ${saved.name} (${saved.protectedOnly ? "protected" : "all branches"})`,
        );
      });
    },
  });

  protected readonly secretList = $command({
    name: "list",
    description: "List encrypted CI secret names and metadata",
    flags: z.object({
      project: CiCommand.TARGET_FLAGS.project,
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const { project, projectId } = await this.projects.named(
          flags.project,
          context,
        );
        context.project = project;
        const res = await this.secretsApi.listCiSecrets({
          params: { projectId },
        });
        if (flags.output === "json") {
          this.render.json(print, res);
          return;
        }
        this.render.list(
          print,
          res.secrets.map((s) => ({
            handle: s.name,
            title: s.protectedOnly ? "protected" : "all branches",
            fields: [s.updatedAt],
          })),
          undefined,
          "No CI secrets configured.",
        );
      });
    },
  });

  protected readonly secretDelete = $command({
    name: "delete",
    description: "Delete an encrypted CI secret",
    args: z.text({ title: "name", description: "Secret name" }),
    flags: z.object({
      project: CiCommand.TARGET_FLAGS.project,
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const name = args.trim();
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const { project, projectId } = await this.projects.named(
          flags.project,
          context,
        );
        context.project = project;
        await this.secretsApi.deleteCiSecret({
          params: { projectId, name },
        });
        this.render.written(
          print,
          flags.output,
          { deleted: true, name },
          `Deleted CI secret ${name}`,
        );
      });
    },
  });

  protected readonly secret = $command({
    name: "secret",
    description: "Manage encrypted project CI secrets (ci:secrets)",
    children: [this.secretSet, this.secretList, this.secretDelete],
    handler: async ({ help }) => {
      help();
    },
  });

  public readonly ci = $command({
    name: "ci",
    description: "Lore CI pipelines, runs, logs, and encrypted secrets",
    children: [
      this.pipelines,
      this.runs,
      this.run,
      this.logs,
      this.dispatch,
      this.cancel,
      this.rerun,
      this.pipeline,
      this.secret,
    ],
    handler: async ({ help }) => {
      help();
    },
  });
}
