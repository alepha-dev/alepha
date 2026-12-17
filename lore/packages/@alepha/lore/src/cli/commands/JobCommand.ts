import type {
  HostJobController,
  ProjectMachineController,
} from "@lore/core/api";
import { $inject, z } from "alepha";
import { $command, UsageError } from "alepha/command";
import { DateTimeProvider } from "alepha/datetime";
import { $client } from "alepha/server/links";

import { LoreClientService } from "../services/LoreClientService.ts";
import { LoreJobStatus } from "../services/LoreJobStatus.ts";
import { LoreOutput } from "../services/LoreOutput.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";
import {
  type LoreRefusalContext,
  LoreRefusals,
} from "../services/LoreRefusals.ts";

/**
 * `lore job`: a project's host jobs from a shell (#Q3984), the twins of
 * `job_list`, `job_get`, `job_cancel`, `job_move` (#Q5293) and `job_poke`
 * (#Q4456), `job_freeze`
 * and `job_unfreeze` (#Q4917), `job_pull_request_land` (#Q5087) and
 * `job_landing_now` (#Q5101), plus `logs`, which follows a running job's
 * output until it ends.
 */
export class JobCommand {
  protected readonly client = $inject(LoreClientService);
  protected readonly projects = $inject(LoreProjectResolver);
  protected readonly refusals = $inject(LoreRefusals);
  protected readonly render = $inject(LoreOutput);
  protected readonly jobStatus = $inject(LoreJobStatus);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * How often `logs --follow` asks for more. A field so a spec can shorten it.
   */
  protected pollMillis = 2_000;

  /**
   * ⚠️ Declared after `client`: a field initializer reading a field declared
   * below it sees `undefined`.
   */
  protected readonly api = $client<HostJobController>(this.client.scope());
  protected readonly machineApi = $client<ProjectMachineController>(
    this.client.scope(),
  );

  protected static readonly STATUSES = [
    "queued",
    "running",
    "succeeded",
    "failed",
    "cancelled",
    "timed_out",
  ] as const;

  public readonly list = $command({
    name: "list",
    description: "The project's host jobs, newest first",
    flags: z.object({
      project: z
        .text({
          aliases: ["p"],
          description: "The project, by slug or id. Defaults to LORE_PROJECT.",
        })
        .optional(),
      status: z
        .enum(JobCommand.STATUSES)
        .describe("Only the jobs in this status.")
        .optional(),
      limit: z
        .integer()
        .min(1)
        .max(500)
        .describe("How many jobs, newest first. Defaults to 50.")
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const { projectId } = await this.projects.named(flags.project, context);
        const { items, frozenAt } = await this.api.listProjectJobs({
          params: { projectId },
          query: { limit: flags.status ? 500 : (flags.limit ?? 50) },
        });
        const jobs = (
          flags.status
            ? items.filter((item) => item.status === flags.status)
            : items
        ).slice(0, flags.limit ?? 50);
        if (flags.output === "json") {
          this.render.json(print, {
            jobs,
            ...(frozenAt ? { frozenAt } : {}),
          });
          return;
        }
        if (frozenAt) print(`Jobs frozen since ${frozenAt}`);
        this.render.list(
          print,
          jobs.map((job) => ({
            handle: job.id,
            title: `${job.kind} ${job.status}`,
            fields: [
              job.machineSlug ? `on ${job.machineSlug}` : "",
              job.subjectType ? `${job.subjectType} ${job.subjectId}` : "",
              job.startedByName ? `by ${job.startedByName}` : "",
              job.queuedAt,
            ].filter(Boolean),
          })),
          undefined,
          this.jobStatus.empty(flags.status, "in this project"),
        );
      });
    },
  });

  public readonly get = $command({
    name: "get",
    description: "One job: what it ran, its status and its result",
    args: z.text({ title: "id", description: "The job's id." }),
    flags: z.object({
      log: z
        .boolean()
        .describe("Also print the job's log, both streams.")
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const job = await this.api.getJob({ params: { jobId: args } });
        const log = flags.log ? await this.readFullLog(args) : undefined;
        if (flags.output === "json") {
          this.render.json(print, {
            ...job,
            ...(log ? { stdout: log.stdout, stderr: log.stderr } : {}),
          });
          return;
        }
        this.render.entity(print, {
          fields: [
            ["Job", job.id],
            ["Kind", job.kind],
            ["Status", job.status],
            ["Machine", job.machineSlug],
            ["Agent", job.input.agent],
            // The model that ran (#Q4304): the run's, or the one its agent
            // CLI reported, as the job page names it.
            ["Model", job.input.model ?? job.model],
            ["Workspace", job.input.workspace],
            // What code it found (#E173): the source, its ref or branch, and
            // the commit the host resolved.
            ["Source", job.input.source?.mode],
            ["Ref", job.input.source?.ref],
            ["Branch", job.input.source?.branch],
            ["Commit", job.commit],
            // Its pull requests and where they stand (#Q4369).
            [
              "Pull request",
              job.pullRequests?.length
                ? job.pullRequests
                    .map(
                      (pr) =>
                        `#${pr.number} ${pr.state}${pr.checks !== "none" ? `, checks ${pr.checks}` : ""}${pr.review !== "none" ? `, ${pr.review.replace("_", " ")}` : ""}`,
                    )
                    .join("; ")
                : undefined,
            ],
            [
              "Subject",
              job.subjectType
                ? `${job.subjectType} ${job.subjectId}`
                : undefined,
            ],
            ["Started by", job.startedByName],
            ["Queued", job.queuedAt],
            ["Started", job.startedAt],
            ["Ended", job.endedAt],
            // When its log last moved (#Q4718): a silent running job is stuck.
            ["Last output", job.lastEventAt],
            ["Exit code", job.exitCode],
            ["Reason", job.reason],
            ["Warning", job.warning],
            // Its steps (#Q4433): the quests its key accepted, done of total,
            // or for a single quest its objectives.
            [
              "Steps",
              job.steps
                ? `${job.steps.done} of ${job.steps.total} ${job.steps.unit === "objective" ? "objectives" : "quests"}`
                : undefined,
            ],
            [
              "Current",
              job.steps?.current ? `#Q${job.steps.current}` : undefined,
            ],
            ["Last step", job.steps?.lastStepAt],
            // The run's own pace (#Q4436): the steps left as a range, which
            // leaves out the review, checks and merge after the last one.
            [
              "Pace",
              job.pace
                ? `about ${job.pace.low} to ${job.pace.high} min for the ${job.pace.left} ${job.steps?.unit === "objective" ? "objectives" : "quests"} left (review, checks and merge not counted)`
                : undefined,
            ],
            // A job with no steps: how long its prompt usually takes (#Q4435).
            [
              "Usually",
              job.usual
                ? `${Math.round(job.usual.low / 6) / 10} to ${Math.round(job.usual.high / 6) / 10} min (last ${job.usual.runs} runs)`
                : undefined,
            ],
            [
              "Pace warning",
              job.pace?.warning
                ? "the steps left may not fit before the job's timeout"
                : undefined,
            ],
            // Every step done long ago, and still running (#Q4910).
            [
              "Past its steps",
              job.overrun
                ? `every step done ${job.overrun.minutes} min ago, and still running`
                : undefined,
            ],
          ],
          sections: [
            ...(job.steps && job.steps.quests.length + job.steps.pending.length
              ? [
                  {
                    title: "Steps",
                    lines: [
                      ...job.steps.quests.map(
                        (quest) =>
                          `${quest.completedAt ? "[x]" : "[ ]"} #Q${quest.shortId} ${quest.title} (${quest.objectives.done}/${quest.objectives.total} objectives)`,
                      ),
                      ...job.steps.pending.map(
                        (quest) =>
                          `[ ] #Q${quest.shortId} ${quest.title} (not accepted yet)`,
                      ),
                    ],
                  },
                ]
              : []),
            ...(log
              ? [
                  { title: "stdout", lines: log.stdout.split("\n") },
                  { title: "stderr", lines: log.stderr.split("\n") },
                ]
              : []),
          ],
        });
      });
    },
  });

  public readonly cancel = $command({
    name: "cancel",
    description:
      "Stop a host job: a queued one ends at once, a running one is killed on its host",
    args: z.text({ title: "id", description: "The job's id." }),
    flags: z.object({ ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const job = await this.api.cancelJob({ params: { jobId: args } });
        this.render.written(
          print,
          flags.output,
          job,
          job.status === "cancelled"
            ? `Cancelled job ${job.id}`
            : `Asked ${job.machineSlug ?? "its machine"} to stop job ${job.id}`,
        );
      });
    },
  });

  public readonly move = $command({
    name: "move",
    description:
      "Move a queued host job to another machine of its project, its own or one lent to it, that runs jobs",
    args: z.text({ title: "id", description: "The job's id." }),
    flags: z.object({
      machine: z.text({
        description: "The machine to move it to, by slug or id.",
      }),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const current = await this.api.getJob({ params: { jobId: args } });
        const machine = await this.machineApi.getMachine({
          params: { projectId: current.projectId, machine: flags.machine },
        });
        const job = await this.api.moveJob({
          params: { jobId: args },
          body: { machineId: machine.id },
        });
        this.render.written(
          print,
          flags.output,
          job,
          `Moved job ${job.id} to ${job.machineSlug ?? machine.slug}`,
        );
      });
    },
  });

  public readonly poke = $command({
    name: "poke",
    description:
      "Send a message to a running agent job: Claude Code reads it after the tool call it is running, Copilot CLI stops that tool call and reads it at once; without one, the Wake up preset",
    args: z.tuple([
      z.text({ title: "id", description: "The job's id." }),
      // A message, not a label: a bare `z.text()` caps at 255.
      z
        .text({
          title: "message",
          description:
            "What to tell the agent. Omitted: check your background watchers are alive, read the state directly, then carry on or finish.",
          size: "rich",
        })
        .optional(),
    ]),
    flags: z.object({ ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const [jobId, message] = args;
        const job = await this.api.pokeJob({
          params: { jobId },
          body: message ? { message } : {},
        });
        this.render.written(
          print,
          flags.output,
          job,
          `Sent a message to job ${job.id} on ${job.machineSlug ?? "its machine"}`,
        );
      });
    },
  });

  public readonly land = $command({
    name: "land",
    description:
      "Land the PR: land a pull request an agent job or a member left open now, with the project's other ready ones: merged if alone, green and clean, else stacked by the landing job into one landing pull request",
    args: z.text({
      title: "number",
      description: "The pull request's number on GitHub.",
    }),
    flags: z.object({
      project: z
        .text({
          aliases: ["p"],
          description: "The project, by slug or id. Defaults to LORE_PROJECT.",
        })
        .optional(),
      note: z
        .text({
          size: "rich",
          atFile: true,
          description:
            "What to ask of the landing job about this pull request: a check to look at, a hint on the conflict.",
        })
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const number = Number(args.replace(/^#/, ""));
        if (!Number.isInteger(number) || number < 1) {
          throw new UsageError(`Not a pull request number: ${args}`);
        }
        const { projectId } = await this.projects.named(flags.project, context);
        const out = await this.api.landProjectPullRequest({
          params: { projectId, number },
          body: flags.note ? { note: flags.note } : {},
        });
        this.render.written(
          print,
          flags.output,
          out,
          `Pull request #${number}: ${JobCommand.landed(out)}`,
        );
      });
    },
  });

  public readonly landNow = $command({
    name: "land-now",
    description:
      "Land now: the project's ready job pull requests land without the five-minute wait, merged if one alone is green and clean, else stacked by the landing job into one landing pull request",
    flags: z.object({
      project: z
        .text({
          aliases: ["p"],
          description: "The project, by slug or id. Defaults to LORE_PROJECT.",
        })
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const { projectId } = await this.projects.named(flags.project, context);
        const out = await this.api.landNow({ params: { projectId } });
        this.render.written(print, flags.output, out, JobCommand.landed(out));
      });
    },
  });

  public readonly stalled = $command({
    name: "stalled",
    description:
      "The pull requests nothing moves: a job's draft its job left, a job's pull request whose job failed, a ready one no landing took, or one modifying .github/workflows/, each with why",
    flags: z.object({
      project: z
        .text({
          aliases: ["p"],
          description: "The project, by slug or id. Defaults to LORE_PROJECT.",
        })
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        const { projectId } = await this.projects.named(flags.project, context);
        const out = await this.api.listStalledPullRequests({
          params: { projectId },
        });
        if (flags.output === "json") {
          this.render.json(print, out);
          return;
        }
        this.render.list(
          print,
          out.items.map((it) => ({
            handle: `#${it.number}`,
            title: `${it.why}  ${it.title}`,
            // Two fields show: the job's reason, else the checks, then when.
            fields: [
              it.reason ??
                [it.checks, it.mergeableState].filter(Boolean).join(" "),
              `since ${it.since}`,
            ].filter(Boolean),
          })),
          undefined,
          "No stalled pull request.",
        );
      });
    },
  });

  /**
   * What Land now and Land the PR did, in one line.
   */
  static landed(out: { outcome: string; jobId?: string }): string {
    if (out.outcome === "merged") return "merged by Lore";
    if (out.outcome === "auto-merge") return "GitHub's auto-merge turned on";
    if (out.outcome === "waiting") {
      return "waiting on its checks: Lore merges it once they pass";
    }
    return `landing job ${out.jobId ?? "queued"}`;
  }

  public readonly logs = $command({
    name: "logs",
    description:
      "Print a job's output; with --follow, keep printing until it ends",
    args: z.text({ title: "id", description: "The job's id." }),
    flags: z.object({
      follow: z
        .boolean()
        .meta({ aliases: ["f"] })
        .describe("Keep printing until the job ends.")
        .optional(),
    }),
    handler: async ({ args, flags, print }) => {
      const context: LoreRefusalContext = {};
      await this.refusals.guard(context, async () => {
        let after = { stdout: 0, stderr: 0 };
        const pending = { stdout: "", stderr: "" };
        const flush = (
          stream: "stdout" | "stderr",
          text: string,
          final: boolean,
        ) => {
          const combined = pending[stream] + text;
          if (!combined) return;
          if (final) {
            pending[stream] = "";
            print(combined.replace(/\n$/, ""));
            return;
          }
          const cut = combined.lastIndexOf("\n");
          if (cut === -1) {
            pending[stream] = combined;
            return;
          }
          print(combined.slice(0, cut));
          pending[stream] = combined.slice(cut + 1);
        };
        for (;;) {
          const log = await this.api.getJobLog({
            params: { jobId: args },
            query: after,
          });
          const advanced =
            log.next.stdout > after.stdout || log.next.stderr > after.stderr;
          const continuing = log.more && advanced;
          flush("stdout", log.stdout, !continuing);
          flush("stderr", log.stderr, !continuing);
          after = log.next;
          if (continuing) continue;
          if (!flags.follow || !log.live) return;
          await this.dateTime.wait(this.pollMillis);
        }
      });
    },
  });

  /**
   * Drains every chunk of a job's log across `getJobLog` responses (#Q5494).
   */
  protected async readFullLog(
    jobId: string,
  ): Promise<{ stdout: string; stderr: string }> {
    let stdout = "";
    let stderr = "";
    let after = { stdout: 0, stderr: 0 };
    for (;;) {
      const part = await this.api.getJobLog({
        params: { jobId },
        query: after,
      });
      stdout += part.stdout;
      stderr += part.stderr;
      const advanced =
        part.next.stdout > after.stdout || part.next.stderr > after.stderr;
      after = part.next;
      if (!part.more || !advanced) break;
    }
    return { stdout, stderr };
  }

  protected freezeCommand(frozen: boolean) {
    return $command({
      name: frozen ? "freeze" : "unfreeze",
      description: frozen
        ? "Freeze the project's jobs: cancel the queued ones, and start nothing but a run by hand until unfreeze"
        : "Unfreeze the project's jobs: triggers and follow-ups start jobs again",
      flags: z.object({
        project: z
          .text({
            aliases: ["p"],
            description:
              "The project, by slug or id. Defaults to LORE_PROJECT.",
          })
          .optional(),
        ...LoreOutput.FLAGS,
      }),
      handler: async ({ flags, print }) => {
        const context: LoreRefusalContext = {};
        await this.refusals.guard(context, async () => {
          const { projectId } = await this.projects.named(
            flags.project,
            context,
          );
          const out = await this.api.setJobsFrozen({
            params: { projectId },
            body: { frozen },
          });
          this.render.written(
            print,
            flags.output,
            out,
            frozen
              ? `Jobs frozen, ${out.cancelled} queued ${out.cancelled === 1 ? "job" : "jobs"} cancelled`
              : "Jobs unfrozen",
          );
        });
      },
    });
  }

  public readonly freeze = this.freezeCommand(true);
  public readonly unfreeze = this.freezeCommand(false);

  public readonly job = $command({
    name: "job",
    description:
      "A project's host jobs (agent jobs on an Agent host): list, read, follow, poke, cancel or move a queued one, land a job's pull request, and freeze them all",
    children: [
      this.list,
      this.get,
      this.cancel,
      this.move,
      this.poke,
      this.land,
      this.landNow,
      this.stalled,
      this.logs,
      this.freeze,
      this.unfreeze,
    ],
    handler: async ({ help }) => {
      help();
    },
  });
}
