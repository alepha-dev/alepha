import { AccountCreditService } from "@lore/core/api";
import { HOST_JOB_TERMINAL, projects } from "@lore/core/schemas";
import { $inject } from "alepha";
import { users } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import { SecurityProvider, type UserAccountToken } from "alepha/security";
import { BadRequestError, ConflictError, NotFoundError } from "alepha/server";

import { chatAgents } from "../entities/chatAgents.ts";
import { chatMessages } from "../entities/chatMessages.ts";
import { type ChatRoom, chatRooms } from "../entities/chatRooms.ts";
import { chatSessions } from "../entities/chatSessions.ts";
import {
  type ChatSessionWake,
  chatSessionWakes,
} from "../entities/chatSessionWakes.ts";
import type { ChatSessionWakeResource } from "../schemas/chatSessionWakeResourceSchema.ts";
import { ChatAgentEngine } from "./ChatAgentEngine.ts";
import { ChatPersonalRoomService } from "./ChatPersonalRoomService.ts";
import { ChatRoomService } from "./ChatRoomService.ts";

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
  event?: string;
  subjectKind?: string;
  subjectId?: string;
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
 * What fires a wake on time or on an event (a keyed `$job`, an event
 * listener) is the bot-facing tools' (`session_wake_in`, `session_wake_on`).
 */
export class ChatSessionWakes {
  public static readonly MIN_DELAY_SECONDS = 60;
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
  protected readonly agents = $repository(chatAgents);
  protected readonly projects = $repository(projects);
  protected readonly users = $repository(users);
  protected readonly security = $inject(SecurityProvider);
  protected readonly personal = $inject(ChatPersonalRoomService);
  protected readonly engine = $inject(ChatAgentEngine);
  protected readonly credit = $inject(AccountCreditService);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * Asks for a wake of the member's session, replacing its pending one.
   * Refused, with a reason the bot can read, under the guardrails.
   */
  public async request(
    input: ChatSessionWakeRequest,
  ): Promise<ChatSessionWake> {
    const note = input.note.trim();
    if (!note) throw new BadRequestError("A wake needs a note");
    if (note.length > 500) {
      throw new BadRequestError("A wake's note is at most 500 characters");
    }
    const now = this.dateTime.now();
    if (input.kind === "timer") {
      if (!input.wakeAt) throw new BadRequestError("A timer needs its time");
      const delay = this.dateTime.of(input.wakeAt).diff(now, "second");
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
    const at = input.wakeAt ? this.dateTime.of(input.wakeAt) : now;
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
    try {
      return await this.wakes.create({
        projectId: input.projectId,
        roomId: input.roomId,
        pendingRoomId: input.roomId,
        userId: input.userId,
        kind: input.kind,
        note,
        ...(input.wakeAt
          ? { wakeAt: this.dateTime.of(input.wakeAt).toISOString() }
          : {}),
        ...(input.event ? { event: input.event } : {}),
        ...(input.subjectKind ? { subjectKind: input.subjectKind } : {}),
        ...(input.subjectId ? { subjectId: input.subjectId } : {}),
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
    return done.length > 0;
  }

  /**
   * Cancels a room's pending wake, if it has one.
   */
  public async cancelPending(roomId: string, reason: string): Promise<void> {
    await this.wakes.updateMany(
      { pendingRoomId: { eq: roomId } },
      {
        pendingRoomId: null,
        cancelledAt: this.dateTime.nowISOString(),
        cancelReason: reason,
      },
    );
  }

  /**
   * Fires a pending wake once, whichever replica calls it: see the class.
   * `event` says what happened, for an event wake.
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
      if (state === "busy") return this.defer(wake);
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
        return this.defer(wake);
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
    const resolved = await this.engine.of(room.projectId, agentRow);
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
   * {@link MAX_CHAIN_HOURS} hours expires at its next fire.
   */
  protected async defer(
    wake: ChatSessionWake,
  ): Promise<ChatSessionWakeOutcome> {
    const wakeAt = this.dateTime
      .now()
      .add(ChatSessionWakes.DEFER_SECONDS, "second")
      .toISOString();
    try {
      const back = await this.wakes.updateMany(
        { id: { eq: wake.id }, cancelledAt: { isNull: true } },
        { pendingRoomId: wake.roomId, firedAt: null, wakeAt },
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
