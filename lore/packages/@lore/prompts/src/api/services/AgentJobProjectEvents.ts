import {
  AgentJobs,
  type HostJobSummary,
  JobSessions,
  ProjectEventCatalog,
  ProjectEventFilters,
  ProjectEvents,
  ProjectSecurityService,
  PromptRegistry,
} from "@lore/core/api";
import { type ProjectEventFields, projects } from "@lore/core/schemas";
import { $hook, $inject } from "alepha";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import { prompts } from "../entities/prompts.ts";
import { ContextLimitContinuation } from "./ContextLimitContinuation.ts";
import { PromptService } from "./PromptService.ts";

/**
 * An agent job that ends (#E174, #Q4276): `agent.job.succeeded`,
 * `agent.job.failed` (failed or timed out) and `agent.job.cancelled`
 * (#Q5804, so what waits on a job's end hears a cancel too), raised for
 * every agent job, started by a member, an event or the schedule. A cancel
 * is never reported as an error.
 *
 * - **Nobody is told without a subscription**, not even the member who
 *   started the run (#Q4307, at the owner's request): a subscription to
 *   **Agent job succeeded** or **Agent job failed** is what tells a member,
 *   once, and a click opens the job's page. Until then a run by hand told
 *   its starter in-app by itself (`notifies: starter_id`), which rang for
 *   runs nobody asked to hear about.
 * - `starter_id` is still a field of the event, the member who started a
 *   run by hand, for a channel's message or a later "jobs I started" filter.
 *
 * A job that failed or timed out is also logged at error level (#Q4329),
 * which the app's sigil files in Errors: nobody watches an agent job run,
 * so its failure would otherwise be silent. The message names only the
 * prompt and the kind (`Agent job work-epic timed out`), so repeats bump one
 * error; the job, the host and the reason go in the log's data. Its
 * identifiers (`jobId`, `projectId`, the prompt, the status) travel beside
 * the message as the error's context (#Q4748), and the error's page links
 * the newest job for a reader holding `machine:read` in its project. The host
 * and the reason are not under an id's key, so `sigilErrorContext` keeps
 * them in the log: the page reads the reason from the job, behind its gate.
 *
 * **Where it lands** (#Q4748): in the instance sigil's project, every
 * project's failures alike, and not in the job's own project. These errors
 * are the operator's signal that the instance's agent jobs fail (a host
 * down, a timeout too short); the project hears of its own runs through
 * `agent.job.failed`, which a member subscribes to.
 *
 * Read with `machine:read`, like the hosts, and offered only while the project
 * has the `prompts` capability (#E175): off, no agent job runs.
 *
 * A subscription narrows either to one prompt (#Q4997) by its `prompt`
 * field: "email me when the nightly dependency update fails". The picker
 * offers the prompts the project lists, built-ins first.
 */
export class AgentJobProjectEvents {
  protected static readonly DEFINITIONS = [
    {
      name: "agent.job.succeeded",
      label: "Agent job succeeded",
      outcome: "succeeded",
      badge: { tone: "success", label: "Job succeeded" },
    },
    {
      name: "agent.job.failed",
      label: "Agent job failed",
      outcome: "failed",
      badge: { tone: "error", label: "Job failed" },
    },
    {
      name: "agent.job.cancelled",
      label: "Agent job cancelled",
      outcome: "cancelled",
      badge: { tone: "warning", label: "Job cancelled" },
    },
  ] as const;

  protected readonly catalog = $inject(ProjectEventCatalog);
  protected readonly jobSessions = $inject(JobSessions);
  protected readonly filters = $inject(ProjectEventFilters);
  protected readonly service = $inject(PromptService);
  protected readonly events = $inject(ProjectEvents);
  protected readonly registry = $inject(PromptRegistry);
  protected readonly agents = $inject(AgentJobs);
  protected readonly continuations = $inject(ContextLimitContinuation);
  protected readonly projects = $repository(projects);
  protected readonly prompts = $repository(prompts);
  protected readonly log = $logger();

  constructor() {
    this.filters.register("prompt", (projectId) =>
      this.service.listFilterOptions(projectId),
    );
    for (const definition of AgentJobProjectEvents.DEFINITIONS)
      this.catalog.register({
        name: definition.name,
        label: definition.label,
        badge: definition.badge,
        resource: "jobs",
        subject: "job",
        fields: {
          job_id: "text",
          prompt: "text",
          cause: "text",
          host: "text",
          duration_secs: "number",
          reason: "text",
          reply: "text",
          starter_id: "member",
        },
        permission: "machine:read",
        needs: { capability: "prompts" },
        filter: { field: "prompt", resource: "prompt" },
        message: (it) => this.message(it, definition.outcome),
      });
  }

  /**
   * "Triage feedback and errors succeeded in 1 min 12 s", then the reply's
   * first line, or the reason.
   */
  protected message(
    fields: ProjectEventFields,
    outcome: "succeeded" | "failed" | "cancelled",
  ): { title: string; text: string } {
    const text = (key: string) =>
      typeof fields[key] === "string" ? (fields[key] as string) : "";
    const seconds =
      typeof fields.duration_secs === "number" ? fields.duration_secs : 0;
    const timedOut = text("reason").includes("timeout");
    return {
      title: `${text("title") || "Agent job"} ${
        outcome === "succeeded"
          ? "succeeded"
          : outcome === "cancelled"
            ? "was cancelled"
            : timedOut
              ? "timed out"
              : "failed"
      } in ${AgentJobProjectEvents.duration(seconds)}`,
      text:
        outcome === "succeeded"
          ? text("reply") || "It ended with no reply."
          : outcome === "cancelled"
            ? text("reason") || "It was cancelled."
            : text("reason") || "Read the job's log for why.",
    };
  }

  /**
   * `1 min 12 s`, `45 s`, `2 h 3 min`.
   */
  public static duration(seconds: number): string {
    const s = Math.max(0, Math.round(seconds));
    if (s < 60) return `${s} s`;
    const minutes = Math.floor(s / 60);
    if (minutes < 60) return `${minutes} min ${s % 60} s`;
    return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  }

  protected readonly onJobEnded = $hook({
    on: "host:job:ended",
    handler: async ({ job }) => {
      if (job.kind !== "agent") return;
      if (
        job.status !== "succeeded" &&
        job.status !== "failed" &&
        job.status !== "timed_out" &&
        job.status !== "cancelled"
      ) {
        return;
      }
      // A run continued automatically is not over (#Q5866): its chain's
      // last attempt tells, or `chainEnded` when the continuation does not
      // start after all.
      if (this.continuations.shouldSchedule(job)) return;
      await this.chainEnded(job);
    },
  });

  /**
   * Tells of a job's end: its error, then its project event. Called for
   * every agent job that ends with no automatic continuation queued, and by
   * `ContextLimitContinuation` for one whose continuation was queued and
   * then not started (a host offline, the cap, jobs frozen): that job is
   * its chain's last attempt (#Q5866).
   */
  public async chainEnded(job: HostJobSummary): Promise<void> {
    // Reported whatever the capability: a failure is one either way. A
    // cancel is somebody's choice, never an error.
    if (job.status === "failed" || job.status === "timed_out") {
      this.report(job);
    }
    // A job still running when Prompts was turned off finishes; its end
    // tells nobody (#Q4314).
    if (!(await this.agents.isOn(job.projectId))) return;
    await this.raise(job);
  }

  /**
   * The error Errors shows for a failed or timed-out agent job (#Q4329).
   * Stable per prompt and kind: a job id, a duration or a reason in the
   * message would make every run its own error.
   */
  protected report(job: HostJobSummary): void {
    const prompt = job.prompt ?? job.subjectType ?? "run";
    const kind = job.status === "timed_out" ? "timed out" : "failed";
    this.log.error(`Agent job ${prompt} ${kind}`, {
      projectId: job.projectId,
      jobId: job.id,
      prompt,
      host: job.machineId ?? "",
      status: job.status,
      reason: (
        job.reason ??
        (job.status === "timed_out" ? "It ran past its timeout" : "")
      ).slice(0, 500),
    });
  }

  protected async raise(job: HostJobSummary): Promise<void> {
    // The query every gate of this project makes, cached: its title and slug.
    const project = await this.projects.findOne(
      { where: { id: { eq: job.projectId } } },
      { cache: { ttl: ProjectSecurityService.PROJECT_CACHE_TTL_MS } },
    );
    if (!project) return;
    const started = job.startedAt ?? job.queuedAt;
    const duration = job.endedAt
      ? (Date.parse(job.endedAt) - Date.parse(started)) / 1000
      : 0;
    // A run by hand (or an auto-continuation of one), or a job a member started
    // with no prompt (a text run): its starter, as a field, never an implicit
    // recipient (#Q4307, #Q4982).
    const byHand = ContextLimitContinuation.originOf(job.cause) === "hand";
    const reply = (job.result ?? "")
      .split("\n")
      .map((line) => line.trim())
      .find(Boolean);
    const slug = project.slug || `project-${project.id}`;
    const roomId = await this.jobSessions.roomIdForJob(job.id);
    await this.events.emit({
      projectId: job.projectId,
      name:
        job.status === "succeeded"
          ? "agent.job.succeeded"
          : job.status === "cancelled"
            ? "agent.job.cancelled"
            : "agent.job.failed",
      subjectId: job.id,
      jobId: job.id,
      fields: {
        project: project.title,
        title: await this.titleOf(job),
        url: roomId ? `/${slug}/sessions/${roomId}` : `/${slug}/jobs/${job.id}`,
        job_id: job.id,
        prompt: job.prompt ?? job.subjectType ?? "",
        cause:
          job.cause?.kind === "event"
            ? `event ${job.cause.event ?? ""}`.trim()
            : job.cause?.kind === "continuation" || job.cause?.kind === "chain"
              ? `${job.cause.kind}${job.cause.parentJobId ? ` ${job.cause.parentJobId.slice(0, 8)}` : ""}`
              : (job.cause?.kind ?? "hand"),
        host: job.machineId ?? "",
        duration_secs: Math.round(duration),
        ...(job.status === "succeeded"
          ? reply
            ? { reply: reply.slice(0, 300) }
            : {}
          : {
              reason: (
                job.reason ??
                (job.status === "timed_out" ? "It ran past its timeout" : "")
              ).slice(0, 500),
            }),
        ...(byHand && job.startedBy ? { starter_id: job.startedBy } : {}),
      },
    });
  }

  /**
   * The prompt and its args as a person says them: "Work on quest #Q12
   * Fix the cart". The Running jobs card names its rows with it too.
   */
  public async titleOf(
    job: Pick<HostJobSummary, "projectId" | "prompt" | "args" | "subjectType">,
  ): Promise<string> {
    if (!job.prompt)
      return job.subjectType ? `Agent job (${job.subjectType})` : "Agent job";
    const builtin = this.registry.get(job.prompt);
    const row = builtin
      ? undefined
      : await this.prompts.findOne({
          where: { projectId: { eq: job.projectId }, name: { eq: job.prompt } },
        });
    const title = builtin?.title ?? row?.title ?? job.prompt;
    const args = (job.args ?? [])
      .map(
        // A member arg is named by its name, never by its id.
        (it) =>
          [it.reference, it.title].filter(Boolean).join(" ") ||
          (it.type === "member" ? "" : it.value),
      )
      .filter(Boolean)
      .join(", ");
    return (args ? `${title} ${args}` : title).slice(0, 300);
  }
}
