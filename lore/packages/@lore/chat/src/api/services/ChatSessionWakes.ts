import {
  AccountCreditService,
  AgentJobs,
  HostJobs,
  JobKeyService,
  type ProjectEvent,
  ProjectEventListeners,
  ProjectSecurityService,
  QuestStatusPort,
} from "@lore/core/api";
import {
  formatReference,
  HOST_JOB_TERMINAL,
  projects,
} from "@lore/core/schemas";
import { $inject, z } from "alepha";
import { $job } from "alepha/api/jobs";
import { users } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import { SecurityProvider, type UserAccountToken } from "alepha/security";
import { BadRequestError, ConflictError, NotFoundError } from "alepha/server";

import { bots } from "../entities/bots.ts";
import { chatMessages } from "../entities/chatMessages.ts";
import { type ChatRoom, chatRooms } from "../entities/chatRooms.ts";
import { chatSessions } from "../entities/chatSessions.ts";
import {
  type ChatSessionWake,
  chatSessionWakes,
} from "../entities/chatSessionWakes.ts";
import type { ChatSessionWakeResource } from "../schemas/chatSessionWakeResourceSchema.ts";
import { BotEngine } from "./BotEngine.ts";
import { ChatCredentials } from "./ChatCredentials.ts";
import { ChatPersonalRoomService } from "./ChatPersonalRoomService.ts";
import { ChatRoomService } from "./ChatRoomService.ts";
import { JobSessionService } from "./JobSessionService.ts";

/**
 * What a wake asks for, as the bot-facing tools give it.
 */
export interface ChatSessionWakeRequest {
  projectId: number;
  roomId: string;
  /**
   * The member whose rights the woken turn uses.
   */
  userId: string;
  kind: "timer" | "event";
  note: string;
  /**
   * A timer's time, at least {@link ChatSessionWakes.MIN_DELAY_SECONDS} away.
   */
  wakeAt?: string;
  /**
   * A timer's delay from now, in place of `wakeAt` (#Q5805): measured from
   * the same instant the guard reads, so a minute is never a second short.
   */
  delaySeconds?: number;
  event?: string;
  subjectKind?: string;
  subjectId?: string;
  /**
   * An event wake on a quest: the status it waits for (#Q5804).
   */
  targetStatus?: string;
}

/**
 * What one {@link ChatSessionWakes.fire} did: `fired` (the turn started),
 * `deferred` (a turn was running, or the job still queued: the wake waits
 * {@link ChatSessionWakes.DEFER_SECONDS} more), `cancelled` (a check
 * failed, with its reason), or `gone` (no pending wake by that id: fired,
 * cancelled or replaced already, by this replica or another).
 */
export type ChatSessionWakeOutcome =
  | { outcome: "fired"; messageId: string }
  | { outcome: "deferred"; wakeAt: string }
  | { outcome: "cancelled"; reason: string }
  | { outcome: "gone" };

/**
 * Wakes an Agents session (#Q5803): Lore starts a turn in a Lore, custom-bot
 * or Job session on its member's behalf, after a timer or on an event, as
 * the bot asked. A chat turn otherwise ends when it answers, and nothing but
 * a member's message starts the next one.
 *
 * - **One pending wake per room**: a new request replaces the pending one,
 *   and `pendingRoomId`'s unique index refuses a second pending row.
 * - **Fire once** ({@link fire}): the row is claimed atomically (clearing
 *   `pendingRoomId` where it is still set), so of two replicas only one
 *   posts. Then every right is checked again, as the member: a failing
 *   check cancels the wake with its reason and posts nothing.
 * - **Every wake is a paid turn**: a timer is at least a minute away, and a
 *   room takes at most {@link MAX_CHAIN} wakes in a row, within
 *   {@link MAX_CHAIN_HOURS} hours, with no member message between them;
 *   the member's next message starts a new chain.
 *
 * A wake with a time (a timer, or any wake deferred) fires from a delayed
 * `$job` keyed by the wake and its time ({@link timerJob}, #Q5805), and a
 * sweep every minute ({@link sweepJob}) fires one whose job was lost; the
 * atomic claim of {@link fire} makes the two fire it once. An event wake
 * fires from its event listener (`session_wake_on`).
 */
export class ChatSessionWakes {
  public static readonly MIN_DELAY_SECONDS = 60;
  /**
   * The longest timer `session_wake_in` sets: a day (#Q5805).
   */
  public static readonly MAX_TIMER_MINUTES = 1440;
  public static readonly MAX_CHAIN = 20;
  public static readonly MAX_CHAIN_HOURS = 24;
  /**
   * How long a wake that found a turn running waits before it tries again.
   */
  public static readonly DEFER_SECONDS = 60;

  protected readonly log = $logger();
  protected readonly wakes = $repository(chatSessionWakes);
  protected readonly messages = $repository(chatMessages);
  protected readonly rooms = $repository(chatRooms);
  protected readonly sessions = $repository(chatSessions);
  protected readonly agents = $repository(bots);
  protected readonly projects = $repository(projects);
  protected readonly users = $repository(users);
  protected readonly security = $inject(SecurityProvider);
  protected readonly personal = $inject(ChatPersonalRoomService);
  protected readonly engine = $inject(BotEngine);
  protected readonly credit = $inject(AccountCreditService);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly jobKeys = $inject(JobKeyService);
  protected readonly jobSessions = $inject(JobSessionService);
  protected readonly hostJobs = $inject(HostJobs);
  protected readonly projectSecurity = $inject(ProjectSecurityService);
  protected readonly questStatus = $inject(QuestStatusPort);
  protected readonly listeners = $inject(ProjectEventListeners);
  protected readonly agentJobs = $inject(AgentJobs);
  protected readonly credentials = $inject(ChatCredentials);

  /**
   * The statuses a quest wake may wait for (#Q5804): `QuestStatus`, which
   * Plan owns.
   */
  public static readonly QUEST_STATUSES = [
    "draft",
    "todo",
    "in_progress",
    "on_hold",
    "review",
    "landing",
    "completed",
    "shelved",
  ] as const;

  /**
   * The steps a quest takes to `completed`, in order (#Q5832): a wake
   * waiting for one of them on a quest already further along answers
   * `reached` at once (`landing` asked of a completed quest, `review` of a
   * landing one), since the quest does not come back through it.
   */
  public static readonly FORWARD: ReadonlyArray<string> = [
    "in_progress",
    "review",
    "landing",
    "completed",
  ];

  /**
   * The event a wake on a quest waits for, and the ones that end a job
   * (#Q5804). A job wake records `agent.job.ended`, the three's family.
   */
  public static readonly QUEST_EVENT = "quest.status_changed";
  public static readonly JOB_EVENT = "agent.job.ended";
  public static readonly JOB_END_EVENTS: ReadonlyArray<string> = [
    "agent.job.succeeded",
    "agent.job.failed",
    "agent.job.cancelled",
  ];

  constructor() {
    // Fires the event wakes (#Q5804): heard only while one is pending, so
    // an event nobody waits on costs no delivery job.
    this.listeners.register({
      name: "chat-wakes",
      listens: (projectId, event) => this.listensTo(projectId, event),
      receive: (event) => this.receive(event),
    });
  }

  /**
   * Fires a wake at its time (#Q5805). Pushed once per wake and time, keyed
   * by both ({@link timerKey}): a wake deferred to a later time is pushed
   * again under its new key, and a replaced or cancelled one is cancelled by
   * its key. A push the job missed is the sweep's.
   */
  public readonly timerJob = $job({
    name: "chat.wake-session",
    description: "Fires an Agents session's wake at its time.",
    schema: z.object({ wakeId: z.uuid() }),
    retention: { ok: { days: 2 }, error: { days: 14 } },
    handler: async ({ payload }) => {
      await this.fireAndArm(payload.wakeId);
    },
  });

  /**
   * The safety net (#Q5805): a pending wake whose time passed and whose
   * delayed job was lost (a restart, a dropped timer) fires here, once.
   */
  public readonly sweepJob = $job({
    name: "chat.sweep-wakes",
    description:
      "Fires the Agents session wakes whose time passed, every minute.",
    cron: "* * * * *",
    timeout: [50, "seconds"],
    handler: async () => {
      const fired = await this.sweep();
      if (fired > 0)
        this.log.info("Session wakes fired by the sweep", { fired });
    },
  });

  /**
   * Asks a timer wake of a session (#Q5805): `session_wake_in` and
   * `lore session wake in`. The session is `roomId`, or the caller's own,
   * read from its job key (a Lore or custom-bot session's room, a Job
   * session's job). Answers the wake and how many chained wakes are left.
   */
  public async requestTimer(input: {
    projectId: number;
    user: UserAccountToken;
    roomId?: string;
    minutes: number;
    note: string;
  }): Promise<{ wake: ChatSessionWakeResource; wakesLeft: number }> {
    const roomId = input.roomId ?? (await this.callerRoom(input.projectId));
    if (!roomId) {
      throw new BadRequestError(
        "Name the session to wake by its room id: only a bot's own session is found from its key",
      );
    }
    await this.personal.sessionRoom(input.projectId, roomId, input.user.id);
    const wake = await this.request({
      projectId: input.projectId,
      roomId,
      userId: input.user.id,
      kind: "timer",
      note: input.note,
      delaySeconds: input.minutes * 60,
    });
    return {
      wake: ChatSessionWakes.toResource(wake),
      wakesLeft: Math.max(0, ChatSessionWakes.MAX_CHAIN - wake.chain),
    };
  }

  /**
   * Asks an event wake of a session (#Q5804): `session_wake_on` and
   * `lore session wake on`. It fires when quest `quest` changes status (to
   * `status`, when given) or when job `job` ends, whatever its end. The
   * session is `roomId`, or the caller's own. The member needs to read the
   * subject. A target already reached answers so and asks nothing, as does
   * one the quest is already past (a later step of {@link FORWARD}). A job whose end raises no event (not an agent
   * job, or the project's Prompts off) is refused: its wake could never fire.
   */
  public async requestEvent(input: {
    projectId: number;
    user: UserAccountToken;
    roomId?: string;
    quest?: number;
    status?: string;
    job?: string;
    note: string;
  }): Promise<{
    wake?: ChatSessionWakeResource;
    wakesLeft?: number;
    reached?: string;
  }> {
    if ((input.quest === undefined) === (input.job === undefined)) {
      throw new BadRequestError("Name one quest or one job to wake on");
    }
    if (input.status && input.quest === undefined) {
      throw new BadRequestError("A status is a quest's: name the quest");
    }
    const roomId = input.roomId ?? (await this.callerRoom(input.projectId));
    if (!roomId) {
      throw new BadRequestError(
        "Name the session to wake by its room id: only a bot's own session is found from its key",
      );
    }
    await this.personal.sessionRoom(input.projectId, roomId, input.user.id);

    let subject: {
      event: string;
      subjectKind: string;
      subjectId: string;
      targetStatus?: string;
    };
    if (input.quest !== undefined) {
      const ref = formatReference("quest", input.quest);
      const quest = (await this.projectSecurity.holds(
        input.projectId,
        input.user.id,
        "quest:read",
      ))
        ? await this.questStatus.read(input.projectId, input.quest)
        : undefined;
      if (!quest) throw new NotFoundError(`No quest ${ref} in this project`);
      if (input.status && quest.status === input.status) {
        return { reached: `${ref} is already ${input.status}` };
      }
      const target = input.status
        ? ChatSessionWakes.FORWARD.indexOf(input.status)
        : -1;
      if (
        target >= 0 &&
        ChatSessionWakes.FORWARD.indexOf(quest.status) > target
      ) {
        return {
          reached: `${ref} is already ${quest.status}, past ${input.status}`,
        };
      }
      subject = {
        event: ChatSessionWakes.QUEST_EVENT,
        subjectKind: "quest",
        subjectId: String(input.quest),
        ...(input.status ? { targetStatus: input.status } : {}),
      };
    } else {
      const jobId = input.job!;
      const job = await this.hostJobs.get(jobId);
      const readable =
        job &&
        job.projectId === input.projectId &&
        (await this.projectSecurity.holds(
          input.projectId,
          input.user.id,
          "machine:read",
        )) &&
        (await this.hostJobs.canReadJob(job, input.user.id));
      if (!job || !readable) throw new NotFoundError("No such job");
      if (HOST_JOB_TERMINAL.includes(job.status)) {
        return {
          reached: `Job ${jobId.slice(0, 8)} has already ended: ${job.status}`,
        };
      }
      // Only an agent job's end is raised, and only while Prompts is on
      // (`AgentJobProjectEvents`): any other wake would wait a day for
      // nothing (#Q5832).
      if (job.kind !== "agent") {
        throw new BadRequestError(
          `Job ${jobId.slice(0, 8)} is a ${job.kind} job: only an agent job's end wakes a session. Set a timer instead (session_wake_in)`,
        );
      }
      if (!(await this.agentJobs.isOn(input.projectId))) {
        throw new BadRequestError(
          "Prompts is off in this project, so no job's end is raised: set a timer instead (session_wake_in)",
        );
      }
      subject = {
        event: ChatSessionWakes.JOB_EVENT,
        subjectKind: "job",
        subjectId: jobId,
      };
    }
    const wake = await this.request({
      projectId: input.projectId,
      roomId,
      userId: input.user.id,
      kind: "event",
      note: input.note,
      ...subject,
    });
    return {
      wake: ChatSessionWakes.toResource(wake),
      wakesLeft: Math.max(0, ChatSessionWakes.MAX_CHAIN - wake.chain),
    };
  }

  /**
   * Whether a pending event wake of the project waits on this event.
   */
  protected async listensTo(
    projectId: number,
    event: string,
  ): Promise<boolean> {
    const subjectKind = ChatSessionWakes.subjectKindOf(event);
    if (!subjectKind) return false;
    const pending = await this.wakes.findOne({
      where: {
        projectId: { eq: projectId },
        pendingRoomId: { isNotNull: true },
        kind: { eq: "event" },
        subjectKind: { eq: subjectKind },
      },
    });
    return !!pending;
  }

  /**
   * Fires the pending event wakes this event matches: its project, its
   * subject, and a quest wake's target status.
   */
  protected async receive(event: ProjectEvent): Promise<void> {
    const subjectKind = ChatSessionWakes.subjectKindOf(event.name);
    if (!subjectKind || event.subjectId === undefined) return;
    const pending = await this.wakes.findMany({
      where: {
        projectId: { eq: event.projectId },
        pendingRoomId: { isNotNull: true },
        kind: { eq: "event" },
        subjectKind: { eq: subjectKind },
        subjectId: { eq: String(event.subjectId) },
      },
      limit: 100,
    });
    const fields = (event.fields ?? {}) as Record<string, unknown>;
    for (const wake of pending) {
      if (
        subjectKind === "quest" &&
        wake.targetStatus &&
        fields.to !== wake.targetStatus
      ) {
        continue;
      }
      await this.fireAndArm(wake.id, ChatSessionWakes.eventText(event));
    }
  }

  /**
   * The subject an event wake on `event` names, or undefined when no wake
   * waits on that event.
   */
  protected static subjectKindOf(event: string): "quest" | "job" | undefined {
    if (event === ChatSessionWakes.QUEST_EVENT) return "quest";
    if (ChatSessionWakes.JOB_END_EVENTS.includes(event)) return "job";
    return undefined;
  }

  /**
   * What happened, as the woken turn reads it: `#Q5793: in_progress →
   * landing`, `job 28ae8ade ended: cancelled`.
   */
  public static eventText(
    event: Pick<ProjectEvent, "name" | "subjectId" | "fields">,
  ): string {
    const fields = (event.fields ?? {}) as Record<string, unknown>;
    if (event.name === ChatSessionWakes.QUEST_EVENT) {
      return `${formatReference("quest", Number(event.subjectId))}: ${String(fields.from)} → ${String(fields.to)}`;
    }
    return `job ${String(event.subjectId).slice(0, 8)} ended: ${event.name.replace("agent.job.", "")}`;
  }

  /**
   * The session the calling job key belongs to (#Q5805): a Lore or
   * custom-bot session's room, else the Job session of the key's job.
   * Undefined for a member's own session or API key.
   */
  public async callerRoom(projectId: number): Promise<string | undefined> {
    const key = await this.jobKeys.current();
    if (!key || key.projectId !== projectId) return undefined;
    return key.chatRoomId ?? (await this.jobSessions.roomIdForJob(key.jobId));
  }

  /**
   * Fires the pending wakes whose time passed (#Q5805). Answers how many
   * fired.
   */
  public async sweep(): Promise<number> {
    const due = await this.wakes.findMany({
      where: {
        pendingRoomId: { isNotNull: true },
        wakeAt: { lte: this.dateTime.nowISOString() },
      },
      orderBy: [{ column: "wakeAt", direction: "asc" }],
      limit: 100,
    });
    let fired = 0;
    for (const wake of due) {
      const done = await this.fireAndArm(wake.id);
      if (done.outcome === "fired") fired++;
    }
    // An event wake that heard nothing in a day expires (#Q5804): it never
    // reaches `fire`, which expires the rest.
    const expired = await this.wakes.findMany({
      where: {
        pendingRoomId: { isNotNull: true },
        kind: { eq: "event" },
        wakeAt: { isNull: true },
        createdAt: {
          lte: this.dateTime
            .now()
            .subtract(ChatSessionWakes.MAX_CHAIN_HOURS, "hour")
            .toISOString(),
        },
      },
      limit: 100,
    });
    for (const wake of expired) {
      await this.cancel(
        wake.id,
        `Expired: the event did not happen within ${ChatSessionWakes.MAX_CHAIN_HOURS} hours`,
      );
    }
    return fired;
  }

  /**
   * {@link fire}, then a deferred wake's job pushed at its new time.
   */
  public async fireAndArm(
    wakeId: string,
    event?: string,
  ): Promise<ChatSessionWakeOutcome> {
    const done = await this.fire(wakeId, event);
    if (done.outcome === "deferred") {
      await this.arm(await this.wakes.getById(wakeId));
    }
    return done;
  }

  /**
   * The delayed job's key: one per wake and time, since a key once used
   * dedups every later push (the execution rows keep it).
   */
  public static timerKey(wake: Pick<ChatSessionWake, "id" | "wakeAt">): string {
    return `wake:${wake.id}:${wake.wakeAt}`;
  }

  /**
   * Pushes the delayed job of a pending wake with a time.
   */
  protected async arm(wake: ChatSessionWake): Promise<void> {
    if (!wake.wakeAt || !wake.pendingRoomId) return;
    await this.timerJob.push(
      { wakeId: wake.id },
      {
        key: ChatSessionWakes.timerKey(wake),
        scheduledAt: new Date(wake.wakeAt),
      },
    );
  }

  /**
   * Cancels the delayed jobs of wakes that were just cancelled or replaced.
   * Best effort: a job that still runs finds its wake gone.
   */
  protected async disarm(ids: ReadonlyArray<string | number>): Promise<void> {
    if (ids.length === 0) return;
    const rows = await this.wakes.findMany({
      where: { id: { inArray: ids.map(String) } },
      limit: ids.length,
    });
    for (const row of rows) {
      if (!row.wakeAt) continue;
      await this.timerJob
        .cancelByKey(ChatSessionWakes.timerKey(row))
        .catch((error) => {
          this.log.warn("A session wake's job could not be cancelled", {
            wakeId: row.id,
            error,
          });
        });
    }
  }

  /**
   * Asks for a wake of the member's session, replacing its pending one.
   * Refused, with a reason the bot can read, under the guardrails.
   */
  public async request(
    input: ChatSessionWakeRequest,
  ): Promise<ChatSessionWake> {
    const asked = input.note.trim();
    if (!asked) throw new BadRequestError("A wake needs a note");
    if (asked.length > 500) {
      throw new BadRequestError("A wake's note is at most 500 characters");
    }
    // The note is posted in the room: no credential a tool answered (#Q5896).
    const note = (await this.credentials.maskOf(input.roomId))
      .text(asked)
      .slice(0, 500);
    const now = this.dateTime.now();
    const wakeAtISO =
      input.delaySeconds !== undefined
        ? now.add(input.delaySeconds, "second").toISOString()
        : input.wakeAt;
    if (input.kind === "timer") {
      if (!wakeAtISO) throw new BadRequestError("A timer needs its time");
      const delay = this.dateTime.of(wakeAtISO).diff(now, "second");
      if (delay < ChatSessionWakes.MIN_DELAY_SECONDS) {
        throw new BadRequestError(
          `A wake is at least ${ChatSessionWakes.MIN_DELAY_SECONDS} seconds away: each one is a paid turn`,
        );
      }
    } else if (!input.event) {
      throw new BadRequestError("An event wake needs its event");
    }

    const room = await this.rooms.findOne({
      where: { id: { eq: input.roomId } },
    });
    if (
      !room ||
      room.projectId !== input.projectId ||
      (!ChatRoomService.isJobRoom(room) && room.personalOf !== input.userId)
    ) {
      throw new NotFoundError("No such session of the member");
    }

    const chain = await this.nextChain(input.roomId);
    const at = wakeAtISO ? this.dateTime.of(wakeAtISO) : now;
    if (chain.chain > ChatSessionWakes.MAX_CHAIN) {
      throw new BadRequestError(
        `This session was woken ${ChatSessionWakes.MAX_CHAIN} times in a row with no message from its member: no more wakes until they write`,
      );
    }
    if (
      at.diff(this.dateTime.of(chain.chainStartedAt), "second") >
      ChatSessionWakes.MAX_CHAIN_HOURS * 3600
    ) {
      throw new BadRequestError(
        `Wakes in a row stop ${ChatSessionWakes.MAX_CHAIN_HOURS} hours after the member's last message: no more wakes until they write`,
      );
    }

    await this.cancelPending(input.roomId, "Replaced by a newer wake");
    let created: ChatSessionWake;
    try {
      created = await this.wakes.create({
        projectId: input.projectId,
        roomId: input.roomId,
        pendingRoomId: input.roomId,
        userId: input.userId,
        kind: input.kind,
        note,
        ...(wakeAtISO
          ? { wakeAt: this.dateTime.of(wakeAtISO).toISOString() }
          : {}),
        ...(input.event ? { event: input.event } : {}),
        ...(input.subjectKind ? { subjectKind: input.subjectKind } : {}),
        ...(input.subjectId ? { subjectId: input.subjectId } : {}),
        ...(input.targetStatus ? { targetStatus: input.targetStatus } : {}),
        chain: chain.chain,
        chainStartedAt: chain.chainStartedAt,
      });
    } catch (error) {
      // The unique `pendingRoomId`: another request won the race.
      throw new ConflictError(
        "Another wake of this session was asked at the same time: try again",
        { cause: error },
      );
    }
    await this.arm(created);
    return created;
  }

  /**
   * The member's own pending wakes in a project, or in one session: a wake
   * starts a turn with its member's rights, so only they see and cancel it.
   */
  public async list(
    projectId: number,
    user: UserAccountToken,
    roomId?: string,
  ): Promise<ChatSessionWakeResource[]> {
    if (roomId) await this.personal.sessionRoom(projectId, roomId, user.id);
    const rows = await this.wakes.findMany({
      where: {
        projectId: { eq: projectId },
        userId: { eq: user.id },
        pendingRoomId: roomId ? { eq: roomId } : { isNotNull: true },
      },
      orderBy: [{ column: "createdAt", direction: "asc" }],
      limit: 100,
    });
    return rows.map((row) => ChatSessionWakes.toResource(row));
  }

  /**
   * Cancels the member's own pending wake. One a replica is firing right
   * now is marked cancelled too, so a deferral does not put it back.
   */
  public async cancelAs(
    projectId: number,
    user: UserAccountToken,
    wakeId: string,
  ): Promise<void> {
    const row = await this.wakes.findOne({ where: { id: { eq: wakeId } } });
    if (!row || row.projectId !== projectId || row.userId !== user.id) {
      throw new NotFoundError("Wake not found");
    }
    await this.personal.sessionRoom(projectId, row.roomId, user.id);
    if (await this.cancel(wakeId, "Cancelled by a member")) return;
    const inFlight = await this.wakes.updateMany(
      {
        id: { eq: wakeId },
        firedAt: { isNotNull: true },
        cancelledAt: { isNull: true },
      },
      {
        cancelledAt: this.dateTime.nowISOString(),
        cancelReason: "Cancelled by a member",
      },
    );
    if (inFlight.length === 0) {
      throw new BadRequestError("This wake already fired or was cancelled");
    }
  }

  /**
   * Cancels a pending wake. Answers whether one was pending.
   */
  public async cancel(wakeId: string, reason: string): Promise<boolean> {
    const done = await this.wakes.updateMany(
      { id: { eq: wakeId }, pendingRoomId: { isNotNull: true } },
      {
        pendingRoomId: null,
        cancelledAt: this.dateTime.nowISOString(),
        cancelReason: reason.slice(0, 500),
      },
    );
    await this.disarm(done);
    return done.length > 0;
  }

  /**
   * Cancels a room's pending wake, if it has one.
   */
  public async cancelPending(roomId: string, reason: string): Promise<void> {
    const done = await this.wakes.updateMany(
      { pendingRoomId: { eq: roomId } },
      {
        pendingRoomId: null,
        cancelledAt: this.dateTime.nowISOString(),
        cancelReason: reason,
      },
    );
    await this.disarm(done);
  }

  /**
   * Fires a pending wake once, whichever replica calls it: see the class.
   * `event` says what happened, for an event wake; a retry of a deferred
   * one reads it back from the row (`firedEvent`, #Q5832).
   */
  public async fire(
    wakeId: string,
    event?: string,
  ): Promise<ChatSessionWakeOutcome> {
    const now = this.dateTime.nowISOString();
    const claimed = await this.wakes.updateMany(
      { id: { eq: wakeId }, pendingRoomId: { isNotNull: true } },
      { pendingRoomId: null, firedAt: now },
    );
    if (claimed.length === 0) return { outcome: "gone" };
    const wake = await this.wakes.getById(wakeId);
    event ??= wake.firedEvent;

    const refuse = async (reason: string): Promise<ChatSessionWakeOutcome> => {
      await this.wakes.updateById(wake.id, {
        firedAt: null,
        cancelledAt: this.dateTime.nowISOString(),
        cancelReason: reason.slice(0, 500),
      });
      this.log.info("Session wake cancelled", { wakeId: wake.id, reason });
      return { outcome: "cancelled", reason };
    };

    try {
      const room = await this.rooms.findOne({
        where: { id: { eq: wake.roomId } },
      });
      if (!room || room.projectId !== wake.projectId) {
        return refuse("The session no longer exists");
      }
      if (room.archivedAt) return refuse("The session is archived");
      if (
        this.dateTime.now().diff(this.dateTime.of(wake.createdAt), "second") >
        ChatSessionWakes.MAX_CHAIN_HOURS * 3600
      ) {
        return refuse(
          `Expired: not fired within ${ChatSessionWakes.MAX_CHAIN_HOURS} hours`,
        );
      }
      const project = await this.projects.findOne({
        where: { id: { eq: wake.projectId } },
      });
      if (!project) return refuse("The project no longer exists");
      if (project.jobsFrozenAt) return refuse("The project's jobs are frozen");
      const user = await this.memberToken(wake.userId);
      if (!user) return refuse("The member no longer exists");

      const state = await this.readiness(room, wake.userId);
      if (state === "busy") return this.defer(wake, event);
      if (state) return refuse(state.reason);
      // The member cancelled it while it was being fired.
      if ((await this.wakes.getById(wake.id)).cancelledAt) {
        return { outcome: "cancelled", reason: "Cancelled by a member" };
      }

      const sent = await this.personal.send(wake.projectId, user, {
        roomId: room.id,
        body: ChatSessionWakes.turnText(wake, event),
        wake: {
          wakeId: wake.id,
          kind: wake.kind,
          note: wake.note,
          ...(event ? { event: event.slice(0, 500) } : {}),
        },
      });
      this.log.info("Session wake fired", {
        wakeId: wake.id,
        roomId: room.id,
        chain: wake.chain,
      });
      return { outcome: "fired", messageId: sent.message.id };
    } catch (error) {
      // A member's message started a turn between the check and the send:
      // nothing was kept, the wake waits its turn.
      if (
        error instanceof ConflictError &&
        error.message === ChatPersonalRoomService.TURN_BUSY
      ) {
        return this.defer(wake, event);
      }
      return refuse(
        error instanceof Error ? error.message : "The wake could not start",
      );
    }
  }

  /**
   * What the bot reads as the woken turn's message.
   */
  public static turnText(
    wake: Pick<ChatSessionWake, "kind" | "note" | "chain">,
    event?: string,
  ): string {
    return [
      wake.kind === "timer"
        ? "Lore woke this session: the timer you set ran out."
        : `Lore woke this session: ${event ?? "the event you waited for happened"}.`,
      `Your note: ${wake.note}`,
      `This is wake ${wake.chain} of at most ${ChatSessionWakes.MAX_CHAIN} in a row before the member writes again.`,
    ].join("\n");
  }

  /**
   * A wake as its page, MCP and the CLI read it.
   */
  public static toResource(row: ChatSessionWake): ChatSessionWakeResource {
    return {
      id: row.id,
      projectId: row.projectId,
      roomId: row.roomId,
      userId: row.userId,
      kind: row.kind,
      note: row.note,
      ...(row.wakeAt ? { wakeAt: row.wakeAt } : {}),
      ...(row.event ? { event: row.event } : {}),
      ...(row.subjectKind ? { subjectKind: row.subjectKind } : {}),
      ...(row.subjectId ? { subjectId: row.subjectId } : {}),
      ...(row.targetStatus ? { targetStatus: row.targetStatus } : {}),
      chain: row.chain,
      createdAt: row.createdAt,
    };
  }

  /**
   * The chain a new wake of the room joins: the last fired wake's plus one,
   * unless a member wrote since it fired.
   */
  protected async nextChain(
    roomId: string,
  ): Promise<{ chain: number; chainStartedAt: string }> {
    const now = this.dateTime.nowISOString();
    const [last] = await this.wakes.findMany({
      where: { roomId: { eq: roomId }, firedAt: { isNotNull: true } },
      orderBy: [{ column: "firedAt", direction: "desc" }],
      limit: 1,
    });
    if (!last?.firedAt) return { chain: 1, chainStartedAt: now };
    const recent = await this.messages.findMany({
      where: {
        roomId: { eq: roomId },
        authorId: { isNotNull: true },
        createdAt: { gt: last.firedAt },
      },
      limit: 20,
    });
    if (recent.some((message) => !message.wake)) {
      return { chain: 1, chainStartedAt: now };
    }
    return { chain: last.chain + 1, chainStartedAt: last.chainStartedAt };
  }

  /**
   * Whether the session can take a turn now: `busy` while a turn runs or
   * the job is still queued (the wake waits), a reason when it never can,
   * undefined when it can.
   */
  protected async readiness(
    room: ChatRoom,
    userId: string,
  ): Promise<"busy" | { reason: string } | undefined> {
    if (ChatRoomService.isJobRoom(room)) {
      if (!room.hostJobId) return { reason: "This Job session has no job" };
      const job = await this.personal.hostJobOf(room.hostJobId);
      if (!job) return { reason: "The session's job no longer exists" };
      if (job.status === "queued") return "busy";
      if (job.status !== "running" && !HOST_JOB_TERMINAL.includes(job.status)) {
        return "busy";
      }
      // Resuming an ended job runs on its account: it still has credit.
      const account = job.input.agentAccount;
      if (HOST_JOB_TERMINAL.includes(job.status) && account) {
        const refusal = await this.credit.refusal(account);
        if (refusal) return { reason: refusal };
      }
      return undefined;
    }
    const sessions = await this.sessions.findMany({
      where: { roomId: { eq: room.id }, userId: { eq: userId } },
      limit: 10,
    });
    for (const session of sessions) {
      if (!session.activeAnswerId) continue;
      const answer = await this.messages.findOne({
        where: { id: { eq: session.activeAnswerId } },
      });
      const status = answer?.agentRun?.status;
      if (status === "running" || status === "paused") return "busy";
    }
    // The bot's agent account still has credit.
    const agentRow =
      room.agent && room.agent !== "lore"
        ? await this.agents.findOne({ where: { id: { eq: room.agent } } })
        : undefined;
    const resolved = await this.engine.ofSession(room, userId, agentRow);
    if (!resolved.ok) return { reason: resolved.reason };
    if (resolved.account) {
      const refusal = await this.credit.refusal(resolved.account);
      if (refusal) return { reason: refusal };
    }
    return undefined;
  }

  /**
   * Puts a claimed wake back, {@link DEFER_SECONDS} later. A wake asked
   * meanwhile replaced it, or the member cancelled it while it was being
   * fired: then it stays cancelled. A wake older than
   * {@link MAX_CHAIN_HOURS} hours expires at its next fire. An event wake
   * keeps what happened (`firedEvent`, #Q5832), which its retry, from the
   * delayed job or the sweep, has no other way to know.
   */
  protected async defer(
    wake: ChatSessionWake,
    event?: string,
  ): Promise<ChatSessionWakeOutcome> {
    const wakeAt = this.dateTime
      .now()
      .add(ChatSessionWakes.DEFER_SECONDS, "second")
      .toISOString();
    try {
      const back = await this.wakes.updateMany(
        { id: { eq: wake.id }, cancelledAt: { isNull: true } },
        {
          pendingRoomId: wake.roomId,
          firedAt: null,
          wakeAt,
          ...(event ? { firedEvent: event.slice(0, 500) } : {}),
        },
      );
      if (back.length === 0) {
        await this.wakes.updateById(wake.id, { firedAt: null });
        return { outcome: "cancelled", reason: "Cancelled by a member" };
      }
      return { outcome: "deferred", wakeAt };
    } catch {
      await this.wakes.updateById(wake.id, {
        firedAt: null,
        cancelledAt: this.dateTime.nowISOString(),
        cancelReason: "Replaced by a newer wake",
      });
      return { outcome: "cancelled", reason: "Replaced by a newer wake" };
    }
  }

  /**
   * The token the woken turn runs with: the member's stored roles, as a
   * prompt run on its owner's behalf builds it (`PromptTriggers`).
   */
  protected async memberToken(
    userId: string,
  ): Promise<UserAccountToken | undefined> {
    const account = await this.users.findOne({ where: { id: { eq: userId } } });
    if (!account) return undefined;
    const realm = account.realm;
    const declared = new Set(
      this.security.getRoles(realm).map((role) => role.name),
    );
    const roles = (account.roles ?? []).filter((role) => declared.has(role));
    return this.security.createUser({ id: userId, roles }, { realm });
  }
}
