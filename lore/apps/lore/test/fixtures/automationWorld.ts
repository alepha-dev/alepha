import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  bots,
  chatCardAnswers,
  chatMentions,
  chatTurnCalls,
  chatMessages,
  chatCredentials,
  chatPendingCalls,
  chatSessionWakes,
  chatRooms,
  chatSessions,
} from "@lore/chat/api";
import {
  HostJobService,
  LoreInboxRecipientProvider,
  MachineCommandTransport,
} from "@lore/core/api";
import { eventSubscriptions, projectEvents } from "@lore/core/api";
import {
  comments,
  hostJobLogs,
  hostJobs,
  jobKeys,
  machineCommands,
  machineInventories,
  machines,
  notificationChannels,
  projectRepositories,
  projects,
} from "@lore/core/schemas";
import {
  ackMachineCommand,
  ConnectedMachineTransport,
  createTestMachine,
  setTestRunners,
} from "@lore/core/testing/machines";
import { FeedbackController } from "@lore/plan/api";
import { feedback, quests } from "@lore/plan/schemas";
import { jobPings, PromptController, PromptTriggers } from "@lore/prompts/api";
import { promptQueue, prompts } from "@lore/prompts/schemas";
import { projectErrors, sigils } from "@lore/ship/schemas";
import { Alepha, AlephaError, RuntimeViolationRecorder } from "alepha";
import { audits } from "alepha/api/audits";
import {
  JobProvider,
  JobQueueProvider,
  jobExecutionEntity,
} from "alepha/api/jobs";
import {
  NotificationInboxRecipientProvider,
  notificationInboxEntity,
} from "alepha/api/notifications";
import { AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { $repository, AlephaOrm } from "alepha/orm";
import { CronProvider } from "alepha/scheduler";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, ServerProvider } from "alepha/server";

import { bootLore, type LoreLayer } from "./bootLore.ts";
import { TestEntityRepositories } from "./entities.ts";
import { ManualCronProvider } from "./ManualCronProvider.ts";

/**
 * The world a prompt run or trigger spec runs in (#E172, #E174): Lore's api and mcp, a
 * project whose one machine runs jobs and reports `claude`, signed in, and
 * helpers to file feedback and to end a job as its machine would.
 *
 * `hostId` is that machine's id, the same value as `machineId`: the agent
 * surfaces still call the machine that runs a job its host.
 */

/**
 * Holds every dispatch: a spec runs the jobs itself, with `drain`, so what
 * ran is decided by the spec and not by the machine's load.
 */
class HeldQueue extends JobQueueProvider {
  public override async dispatch(_name: string, _id: string) {}
  public override async dispatchMany() {}
}

export class AutomationRepos {
  executions = $repository(jobExecutionEntity);
  jobs = $repository(hostJobs);
  repositories = $repository(projectRepositories);
  logs = $repository(hostJobLogs);
  machines = $repository(machines);
  inventories = $repository(machineInventories);
  prompts = $repository(prompts);
  queue = $repository(promptQueue);
  events = $repository(projectEvents);
  commands = $repository(machineCommands);
  errors = $repository(projectErrors);
  sigils = $repository(sigils);
  feedback = $repository(feedback);
  quests = $repository(quests);
  comments = $repository(comments);
  subscriptions = $repository(eventSubscriptions);
  audits = $repository(audits);
  chatSessions = $repository(chatSessions);
  inbox = $repository(notificationInboxEntity);
  bots = $repository(bots);
  chatRooms = $repository(chatRooms);
  chatPendingCalls = $repository(chatPendingCalls);
  chatCredentials = $repository(chatCredentials);
  chatSessionWakes = $repository(chatSessionWakes);
  jobKeys = $repository(jobKeys);
  projects = $repository(projects);
  jobPings = $repository(jobPings);
  channels = $repository(notificationChannels);
  chatMessages = $repository(chatMessages);
  chatMentions = $repository(chatMentions);
  chatCardAnswers = $repository(chatCardAnswers);
  chatTurnCalls = $repository(chatTurnCalls);
}

/**
 * Registers the repositories of `@lore/core/testing/machines` in a container,
 * to be called before its `start()`: the helpers there inject them on first
 * use, which a started container refuses. The read itself fails, there is no
 * database yet, and only the registration is kept.
 */
export const registerTestMachines = async (alepha: Alepha): Promise<void> => {
  await setTestRunners(alepha, "", {}).catch(() => undefined);
};

export const automationWorld = async (
  env: Record<string, unknown> = {},
  /** Substitutions of the spec's own, made before anything boots. */
  configure?: (alepha: Alepha) => void,
  /** What of Lore boots: with `web` and `routes`, its pages render too. */
  layers: LoreLayer[] = ["api", "mcp"],
) => {
  const dataDir = await mkdtemp(join(tmpdir(), "lore-automations-"));
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
      DATA_DIR: dataDir,
      ...env,
    },
  });
  alepha.with({
    provide: MachineCommandTransport,
    use: ConnectedMachineTransport,
  });
  alepha.with({ provide: CronProvider, use: ManualCronProvider });
  alepha.with({ provide: JobQueueProvider, use: HeldQueue });
  // The inbox files by account, as the app wires it (#Q4276).
  alepha.with({
    provide: NotificationInboxRecipientProvider,
    use: LoreInboxRecipientProvider,
  });
  configure?.(alepha);
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaMcp);
  bootLore(alepha, layers);
  const entities = alepha.inject(TestEntityRepositories);
  const repos = alepha.inject(AutomationRepos);
  alepha.inject(RuntimeViolationRecorder);
  await registerTestMachines(alepha);
  await alepha.start();
  // Stored as a `user`, as the token below says: a prompt run with no
  // request builds its token from the owner's stored roles (#Q4775).
  const user = await entities.users.create({ roles: ["user"] });
  const owner: UserAccountToken = { id: user.id, roles: ["user"] };
  const machine = await createTestMachine(alepha, {
    slug: "agent-1",
    createdBy: user.id,
    runners: {
      tools: [
        {
          kind: "agent",
          name: "claude",
          found: true,
          signedIn: true,
          version: "2",
        },
      ],
    },
  });
  let shortIds = 0;
  const baseUrl = alepha.inject(ServerProvider).hostname;
  return {
    alepha,
    dataDir,
    entities,
    repos,
    owner,
    hostId: machine.id,
    machineId: machine.id,
    projectId: machine.projectId,
    baseUrl,
    triggers: alepha.inject(PromptTriggers),
    controller: alepha.inject(PromptController),
    /**
     * Feedback submitted through the inbox's own action, as the owner: its
     * `feedback.created` event recorded with it.
     */
    submit: async (title = "The save button fails") =>
      (
        await alepha.inject(FeedbackController).submitFeedback.fetch(
          {
            params: { projectId: machine.projectId },
            body: { title, description: `${title}: nothing happens.` },
          },
          { user: owner },
        )
      ).data,
    /**
     * A job's key, minted as its machine would pull its spec.
     */
    keyOf: async (jobId: string) => {
      const row = await repos.jobs.getOne({ where: { id: { eq: jobId } } });
      const spec = await alepha.inject(HostJobService).spec(row, baseUrl);
      return String(spec.key);
    },
    /**
     * One MCP tool call with a bearer token.
     */
    mcp: async (token: string, name: string, args: object) => {
      const response = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      return (await response.json()) as {
        result?: { isError?: boolean; content?: Array<{ text?: string }> };
        error?: { message?: string };
      };
    },
    /**
     * A pending feedback item a member wrote, which an agent may read.
     */
    file: (title = "The save button fails") =>
      repos.feedback.create({
        projectId: machine.projectId,
        shortId: ++shortIds,
        title,
        description: `${title}: nothing happens on click.`,
        status: "pending",
        untrusted: false,
      }),
    /**
     * Ends a job as its machine would: the running job's command acknowledged.
     * A queued job is dispatched first.
     */
    finish: async (
      jobId: string | undefined,
      status: "done" | "failed" = "done",
    ) => {
      if (!jobId) throw new AlephaError("The run started no job");
      const job = await repos.jobs.getOne({ where: { id: { eq: jobId } } });
      if (!job.commandId || !job.machineId) {
        throw new AlephaError(`Job ${jobId} was never dispatched`);
      }
      await ackMachineCommand(alepha, job.machineId, {
        id: job.commandId,
        status: "running",
      });
      await ackMachineCommand(alepha, job.machineId, {
        id: job.commandId,
        status,
      });
    },
    /**
     * Runs every held job of these names that is due: the event deliveries
     * and the start of the runs queued behind a job that ended, until none
     * is left.
     */
    drain: async (
      names: string[] = [
        "project-events.deliver",
        "prompts.dequeue",
        "prompts.settle",
      ],
    ) => {
      const jobs = alepha.inject(JobProvider);
      const now = alepha.inject(DateTimeProvider).nowISOString();
      for (let pass = 0; pass < 10; pass++) {
        const due = (
          await repos.executions.findMany({
            where: {
              jobName: { inArray: names },
              status: { inArray: ["pending", "scheduled"] },
            },
          })
        ).filter((row) => !row.scheduledAt || row.scheduledAt <= now);
        if (!due.length) return;
        for (const row of due) {
          if (row.status === "scheduled") {
            await repos.executions.updateById(row.id, { status: "pending" });
          }
          await jobs.processExecution(row.jobName, row.id);
        }
      }
    },
    /**
     * The runs waiting behind a running job of the same args (#Q4354).
     */
    waiting: async () => repos.queue.findMany({}),
    stop: async () => {
      await alepha.stop();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
};

export type AutomationWorld = Awaited<ReturnType<typeof automationWorld>>;
