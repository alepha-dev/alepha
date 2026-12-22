import {
  HostJobs,
  type ProjectEvent,
  ProjectEventDelivery,
  ProjectEventListeners,
  ProjectRecipients,
} from "@lore/core/api";
import {
  HOST_JOB_TERMINAL,
  type HostJob,
  hostJobs,
  notificationChannels,
  type Project,
  projects,
} from "@lore/core/schemas";
import { $inject } from "alepha";
import { users } from "alepha/api/users";
import { $logger } from "alepha/logger";
import { $repository, DatabaseProvider } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "alepha/server";

import { type JobPing, jobPings } from "../entities/jobPings.ts";
import { JobPingNotifications } from "../notifications/JobPingNotifications.ts";
import type { JobPingResource } from "../schemas/jobPingResourceSchema.ts";
import type { JobPingSetBody } from "../schemas/jobPingSetBodySchema.ts";

/**
 * Tells a member once of one agent job's end (#Q5897), "Notify me when it's
 * done" in the status bar's Jobs popover.
 *
 * - **It hears the job's own end event** (`agent.job.succeeded`, `.failed`,
 *   a timeout included, `.cancelled`), as a listener of the project event
 *   deliveries, so it says what a lasting subscription would.
 * - **Once**: delivering deletes the row and queues the member's messages in
 *   one transaction, so a delivery run twice finds nothing the second time.
 * - **A chain is one job** (#Q5866): a job continued automatically raises no
 *   event, its last attempt does, under its own id. The ping stays on the
 *   attempt it was asked for, and the event is matched against every attempt
 *   before it.
 * - **Rights are read again at delivery**: `machine:read` for the member,
 *   `subscription:manage` for the project channels they picked. Refused, the
 *   ping goes and says nothing.
 */
export class JobPingService {
  /**
   * The events that end an agent job.
   */
  public static readonly EVENTS: readonly string[] = [
    "agent.job.succeeded",
    "agent.job.failed",
    "agent.job.cancelled",
  ];

  /**
   * How many attempts a chain is walked over: far past any cap on them
   * (`ContextLimitContinuation`), so a broken link never loops.
   */
  protected static readonly MAX_CHAIN = 20;

  protected readonly log = $logger();
  protected readonly pings = $repository(jobPings);
  protected readonly jobs = $repository(hostJobs);
  protected readonly projects = $repository(projects);
  protected readonly users = $repository(users);
  protected readonly projectChannels = $repository(notificationChannels);
  protected readonly database = $inject(DatabaseProvider);
  protected readonly visibility = $inject(HostJobs);
  protected readonly recipients = $inject(ProjectRecipients);
  protected readonly delivery = $inject(ProjectEventDelivery);
  protected readonly notifications = $inject(JobPingNotifications);
  protected readonly listeners = $inject(ProjectEventListeners);

  constructor() {
    this.listeners.register({
      name: "job-pings",
      // Any ping at all, whatever its project: they are few and short-lived,
      // and the most this costs is a delivery that finds nothing.
      listens: async (_projectId, event) =>
        JobPingService.EVENTS.includes(event) &&
        (await this.pings.findOne({ where: {} })) !== undefined,
      receive: (event) => this.receive(event),
    });
  }

  /**
   * The member's own pings in a project, each on the attempt it waits for.
   */
  public async list(
    projectId: number,
    user: UserAccountToken,
  ): Promise<JobPingResource[]> {
    const rows = await this.pings.findMany({
      where: { memberId: { eq: user.id } },
      limit: 200,
    });
    if (rows.length === 0) return [];
    const jobs = await this.jobs.findMany({
      where: {
        projectId: { eq: projectId },
        id: { inArray: rows.map((it) => it.jobId) },
      },
    });
    const items: JobPingResource[] = [];
    for (const row of rows) {
      const job = jobs.find((it) => it.id === row.jobId);
      if (!job) continue;
      items.push({
        jobId: (await this.lastAttempt(job)).id,
        channels: row.channels,
        projectChannelIds: row.projectChannelIds,
      });
    }
    return items;
  }

  /**
   * Sets, changes or, with nothing picked, removes the member's ping on a
   * job. Refused on a job that has ended: it would never be told.
   */
  public async set(
    projectId: number,
    jobId: string,
    user: UserAccountToken,
    body: JobPingSetBody,
  ): Promise<void> {
    const asked = await this.jobs.findOne({
      where: { id: { eq: jobId }, projectId: { eq: projectId } },
    });
    if (
      !asked ||
      asked.kind !== "agent" ||
      !(await this.visibility.canReadJob(asked, user.id))
    ) {
      throw new NotFoundError("No such job");
    }
    const channels = [...new Set(body.channels)];
    const projectChannelIds = [...new Set(body.projectChannelIds ?? [])];
    const attempts = await this.attemptsOf(asked);
    const held = await this.pings.findMany({
      where: { memberId: { eq: user.id }, jobId: { inArray: attempts } },
    });
    if (channels.length + projectChannelIds.length === 0) {
      for (const row of held) await this.pings.deleteById(row.id);
      return;
    }
    await this.assertProjectChannels(projectId, user, projectChannelIds);
    const last = await this.lastAttempt(asked);
    if (HOST_JOB_TERMINAL.includes(last.status)) {
      throw new ConflictError("This job has already ended");
    }
    const [existing] = held;
    if (existing) {
      await this.pings.updateById(existing.id, { channels, projectChannelIds });
      return;
    }
    const created = await this.pings.create({
      jobId: last.id,
      memberId: user.id,
      channels,
      projectChannelIds,
    });
    // It ended while this was being saved, before anybody listened: said
    // rather than kept for an end that is past. Gone already, it was told.
    const now = await this.lastAttempt(await this.jobs.getById(last.id));
    if (!HOST_JOB_TERMINAL.includes(now.status)) return;
    const removed = await this.pings.deleteMany({ id: { eq: created.id } });
    if (removed.length > 0) {
      throw new ConflictError("This job has already ended");
    }
  }

  protected async assertProjectChannels(
    projectId: number,
    user: UserAccountToken,
    ids: string[],
  ): Promise<void> {
    if (ids.length === 0) return;
    const held = await this.recipients.of(projectId, user);
    if (!held.includes("subscription:manage")) {
      throw new ForbiddenError(
        "Notifying a project channel needs subscription:manage",
      );
    }
    const found = await this.projectChannels.findMany({
      where: { projectId: { eq: projectId }, id: { inArray: ids } },
    });
    if (found.length !== ids.length) {
      throw new BadRequestError("No such channel in this project");
    }
  }

  /**
   * A job's end: every ping on it, or on an attempt it continued, is taken
   * and told.
   */
  public async receive(event: ProjectEvent): Promise<void> {
    const jobId = event.fields.job_id;
    if (!JobPingService.EVENTS.includes(event.name)) return;
    if (typeof jobId !== "string") return;
    const job = await this.jobs.findOne({ where: { id: { eq: jobId } } });
    const project = await this.projects.findById(event.projectId);
    if (!job || !project) return;
    const rows = await this.pings.findMany({
      where: { jobId: { inArray: await this.attemptsOf(job) } },
    });
    // A project channel two members picked is posted to once.
    const channels = new Set<string>();
    for (const row of rows) {
      const routed = await this.database.transactional(async () => {
        const [taken] = await this.pings.deleteMany({ id: { eq: row.id } });
        return taken ? await this.tell(row, project, job, event) : [];
      });
      for (const id of routed) channels.add(id);
    }
    // Past the transaction: a chat room or a webhook is not a row to roll
    // back. One that fails is logged, and never says it twice.
    for (const id of channels) {
      try {
        await this.delivery.post(id, project, event);
      } catch (error) {
        this.log.warn("A job's end could not be posted to a channel", {
          channelId: id,
          jobId: job.id,
          error,
        });
      }
    }
  }

  /**
   * Queues the member's own messages, and answers the project channels they
   * picked and may still notify.
   */
  protected async tell(
    ping: JobPing,
    project: Project,
    job: HostJob,
    event: ProjectEvent,
  ): Promise<string[]> {
    const refused = (permission: string) =>
      this.recipients.refusal(project.id, ping.memberId, permission);
    if (
      (await refused("machine:read")) ||
      !(await this.visibility.canReadJob(job, ping.memberId))
    ) {
      return [];
    }
    const account = await this.users.findById(ping.memberId);
    // Not among the settings it would link to: it is gone once told.
    const { manageUrl: _, ...variables } = await this.delivery.variables(
      project,
      event,
    );
    const lang = this.notifications.lang;
    if (account && ping.channels.includes("inapp")) {
      await this.notifications.inbox.push({
        contact: `lore-user:${account.id}`,
        lang,
        variables,
      });
    }
    if (account && ping.channels.includes("push")) {
      await this.notifications.push.push({
        contact: `lore-user:${account.id}`,
        lang,
        variables: ping.channels.includes("inapp")
          ? { ...variables, inboxAt: event.occurredAt }
          : variables,
      });
    }
    if (account?.email && ping.channels.includes("email")) {
      await this.notifications.email.push({
        contact: account.email,
        lang,
        variables,
      });
    }
    if (ping.projectChannelIds.length === 0) return [];
    return (await refused("subscription:manage")) ? [] : ping.projectChannelIds;
  }

  /**
   * The job and every attempt it continues, itself first.
   */
  protected async attemptsOf(job: HostJob): Promise<string[]> {
    const ids = [job.id];
    let cause = job.cause;
    while (
      cause?.kind === "continuation" &&
      cause.parentJobId &&
      !ids.includes(cause.parentJobId) &&
      ids.length < JobPingService.MAX_CHAIN
    ) {
      ids.push(cause.parentJobId);
      const parent = await this.jobs.findOne({
        where: { id: { eq: cause.parentJobId } },
      });
      cause = parent?.cause;
    }
    return ids;
  }

  /**
   * The newest attempt of the job's chain: itself while nothing continued it.
   */
  protected async lastAttempt(job: HostJob): Promise<HostJob> {
    let last = job;
    for (let i = 0; i < JobPingService.MAX_CHAIN; i++) {
      if (!last.prompt || !HOST_JOB_TERMINAL.includes(last.status)) break;
      const later = await this.jobs.findMany({
        where: {
          projectId: { eq: last.projectId },
          prompt: { eq: last.prompt },
          queuedAt: { gte: last.endedAt ?? last.queuedAt },
        },
        orderBy: [{ column: "queuedAt", direction: "asc" }],
        limit: 50,
      });
      const next = later.find(
        (it) =>
          it.cause?.kind === "continuation" && it.cause.parentJobId === last.id,
      );
      if (!next) break;
      last = next;
    }
    return last;
  }
}
