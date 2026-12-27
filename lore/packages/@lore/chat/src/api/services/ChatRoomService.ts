import { randomUUID } from "node:crypto";

import {
  ChannelRoomRegistry,
  ProjectCapabilityHooks,
  ProjectRoster,
  ProjectSecurityService,
  UserBlockService,
} from "@lore/core/api";
import { BotSprites } from "@lore/core/schemas";
import { $inject, Alepha } from "alepha";
import { FileService } from "alepha/api/files";
import { RankService } from "alepha/api/organizations";
import { DateTimeProvider } from "alepha/datetime";
import { $repository, DatabaseProvider, DbConflictError } from "alepha/orm";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "alepha/server";

import { bots } from "../entities/bots.ts";
import { chatCardAnswers } from "../entities/chatCardAnswers.ts";
import { chatCredentials } from "../entities/chatCredentials.ts";
import { chatMentions } from "../entities/chatMentions.ts";
import { type ChatMessage, chatMessages } from "../entities/chatMessages.ts";
import { chatPendingCalls } from "../entities/chatPendingCalls.ts";
import { chatReactions } from "../entities/chatReactions.ts";
import { chatRoomMembers } from "../entities/chatRoomMembers.ts";
import { type ChatRoom, chatRooms } from "../entities/chatRooms.ts";
import { chatSessions } from "../entities/chatSessions.ts";
import { chatSessionWakes } from "../entities/chatSessionWakes.ts";
import { chatTurnCalls } from "../entities/chatTurnCalls.ts";
import type { ChatRoomBotResource } from "../schemas/chatRoomBotResourceSchema.ts";
import {
  CHAT_PREVIEW_LENGTH,
  type ChatRoomResource,
} from "../schemas/chatRoomResourceSchema.ts";
import { ChatAudience } from "./ChatAudience.ts";
import { ChatBuckets } from "./ChatBuckets.ts";
import { ChatJobRooms } from "./ChatJobRooms.ts";
import { ChatLive } from "./ChatLive.ts";
import { ChatMentionNotifier } from "./ChatMentionNotifier.ts";

/**
 * The room model of Chat (#E161, #Q3925), and its one privacy rule: a private
 * room does not exist for anyone outside it. Every read that names a room
 * goes through {@link visibleRoom}, which answers a 404 for a room that does
 * not exist, one in another project, and a private one the caller is not in,
 * so the three cannot be told apart.
 *
 * Who may do what, beyond the action's `chat:read` / `chat:write` gate:
 *
 * - rename, archive, unarchive: `chat:manage`, or the room's creator;
 * - invite and remove, on a private room: its members with `chat:write`
 *   invite, `chat:manage` or the creator removes;
 * - join, on an open room: `chat:write` (a Viewer reads open rooms and joins
 *   nothing); leave: any member.
 *
 * No transaction, no CASCADE relied on: each write is one row, and a lost
 * race leaves a state the next call reads correctly.
 */
export class ChatRoomService {
  /**
   * The room every project with chat gets, created by the capability hook.
   */
  public static readonly GENERAL = "general";

  /**
   * Whether `room` is the project's own room, `#general` (#Q5757): told by
   * its flag, never its name, so no rename makes another room stand in for
   * it.
   */
  public static isGeneral(room: Pick<ChatRoom, "isDefault">): boolean {
    return room.isDefault === true;
  }

  /**
   * Whether `room` is a project-shared job session room (#E236, #Q5597),
   * owned by `job` or another job-mode bot (#E240, `ChatJobRooms`):
   * excluded from Chat room lists and unreads, readable by any member
   * holding `machine:read`.
   */
  public static isJobRoom(
    room: Pick<ChatRoom, "personalOf" | "hostJobId">,
  ): boolean {
    return ChatJobRooms.isJobRoom(room);
  }

  protected readonly database = $inject(DatabaseProvider);
  protected readonly files = $inject(FileService);
  protected readonly rooms = $repository(chatRooms);
  protected readonly members = $repository(chatRoomMembers);
  protected readonly messages = $repository(chatMessages);
  protected readonly mentions = $repository(chatMentions);
  protected readonly reactions = $repository(chatReactions);
  protected readonly pendingCalls = $repository(chatPendingCalls);
  protected readonly wakes = $repository(chatSessionWakes);
  protected readonly cardAnswers = $repository(chatCardAnswers);
  protected readonly turnCalls = $repository(chatTurnCalls);
  protected readonly credentials = $repository(chatCredentials);
  protected readonly sessions = $repository(chatSessions);
  protected readonly agents = $repository(bots);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly ranks = $inject(RankService);
  protected readonly blocks = $inject(UserBlockService);
  protected readonly roster = $inject(ProjectRoster);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly alepha = $inject(Alepha);

  constructor() {
    // `general`, once, when chat is turned on: in the wizard or in Settings.
    // Turning chat off and on again finds it and creates nothing.
    $inject(ProjectCapabilityHooks).register({
      key: "chat",
      name: "chat.general",
      enabled: async ({ projectId, userId }) => {
        await this.ensureGeneral(projectId, userId);
      },
    });
  }

  /**
   * The project's `#general`, found by its flag (#Q5757), or created. A room
   * already named `general` that lacks the flag (an open room created before
   * it existed) becomes it, since the name is unique per project.
   */
  public async ensureGeneral(
    projectId: number,
    userId?: string,
  ): Promise<ChatRoom> {
    const existing = await this.rooms.findOne({
      where: {
        projectId: { eq: projectId },
        isDefault: { eq: true },
      },
    });
    if (existing) {
      return existing;
    }
    const named = await this.rooms.findOne({
      where: {
        projectId: { eq: projectId },
        name: { eq: ChatRoomService.GENERAL },
      },
    });
    if (
      named &&
      !named.private &&
      !named.personalOf &&
      !named.directKey &&
      !named.agent
    ) {
      return this.rooms.updateById(named.id, {
        isDefault: true,
        archivedAt: null,
      } as never);
    }
    return this.rooms.create({
      projectId,
      name: named
        ? await this.freeGeneralName(projectId)
        : ChatRoomService.GENERAL,
      private: false,
      isDefault: true,
      ...(userId ? { createdBy: userId } : {}),
    });
  }

  /**
   * `general-2`, `general-3`, ...: the first free one, for the rare project
   * whose `general` is a private room made before `#general` had its flag.
   */
  protected async freeGeneralName(projectId: number): Promise<string> {
    for (let n = 2; ; n += 1) {
      const name = `${ChatRoomService.GENERAL}-${n}`;
      const taken = await this.rooms.findOne({
        where: { projectId: { eq: projectId }, name: { eq: name } },
      });
      if (!taken) return name;
    }
  }

  /**
   * Refuse `verb` on the project's `#general` (#Q5757), with a message that
   * says why.
   */
  protected assertNotGeneral(room: ChatRoom, verb: string): void {
    if (ChatRoomService.isGeneral(room)) {
      throw new BadRequestError(
        `#${room.name} is the project's room: every member is in it, and nobody can ${verb} it`,
      );
    }
  }

  /**
   * Every room the user can see in the project: the open ones, and the
   * private ones they are a member of. Archived rooms included, flagged.
   */
  public async visibleRooms(
    projectId: number,
    userId: string,
  ): Promise<ChatRoomResource[]> {
    const rooms = await this.rooms.findMany({
      where: { projectId: { eq: projectId } },
      orderBy: [{ column: "name", direction: "asc" }],
    });
    if (rooms.length === 0) {
      return [];
    }
    const memberships = await this.members.findMany({
      where: { roomId: { inArray: rooms.map((room) => room.id) } },
    });
    const hasDirect = rooms.some((room) => !!room.directKey);
    const readerCount = rooms.some((room) => ChatRoomService.isGeneral(room))
      ? (await this.alepha.inject(ChatAudience).readers(projectId)).length
      : 0;
    const rosterByUser = hasDirect
      ? new Map(
          (await this.roster.of(projectId)).map((entry) => [
            entry.userId,
            entry.name,
          ]),
        )
      : undefined;
    const visible = rooms.flatMap((room) => {
      if (room.personalOf || ChatRoomService.isJobRoom(room)) {
        return [];
      }
      const roomMembers = memberships.filter((it) => it.roomId === room.id);
      const mine = roomMembers.find((it) => it.userId === userId);
      if (room.private && !mine) {
        return [];
      }
      return [
        this.toResource(
          room,
          ChatRoomService.isGeneral(room) ? readerCount : roomMembers.length,
          userId,
          mine,
          rosterByUser,
        ),
      ];
    });
    // One indexed read per room, `(room_id, id)` backwards, at the same
    // time: a project has tens of rooms, not thousands.
    const latest = await Promise.all(
      visible.map((room) =>
        this.messages.findMany({
          where: { roomId: { eq: room.id } },
          orderBy: [{ column: "id", direction: "desc" }],
          limit: 1,
        }),
      ),
    );
    // `#general` keeps the reader's read state in a row like any room's
    // (#Q5757), made the first time they list the rooms, read up to the
    // newest message: the history before they came is not unread to them.
    await Promise.all(
      visible.map((resource, index) => {
        const room = rooms.find((it) => it.id === resource.id)!;
        if (!ChatRoomService.isGeneral(room) || resource.notifyLevel) {
          return Promise.resolve(undefined);
        }
        return this.generalStateOf(room, userId, latest[index]?.[0]?.id);
      }),
    );
    return visible.map((room, index) => {
      const message = latest[index]?.[0];
      return message ? { ...room, lastMessage: this.previewOf(message) } : room;
    });
  }

  /**
   * The reader's row in `#general` (#Q5757), made if missing, read up to
   * `readUpTo`: it holds their read state and notify level, never their
   * membership, which every reader has. Written without a `room.changed`
   * frame, since nothing anyone sees of the room changes.
   */
  public async generalStateOf(
    room: ChatRoom,
    userId: string,
    readUpTo?: string,
  ) {
    const existing = await this.membershipOf(room.id, userId);
    if (existing) return existing;
    try {
      return await this.members.create({
        roomId: room.id,
        userId,
        ...(readUpTo ? { lastReadMessageId: readUpTo } : {}),
      });
    } catch (error) {
      if (!(error instanceof DbConflictError)) throw error;
      return this.membershipOf(room.id, userId);
    }
  }

  protected previewOf(
    message: ChatMessage,
  ): NonNullable<ChatRoomResource["lastMessage"]> {
    const line = message.body.split("\n").find((it) => it.trim()) ?? "";
    return {
      id: message.id,
      createdAt: message.createdAt,
      ...(message.authorId ? { authorId: message.authorId } : {}),
      ...(message.agent ? { agent: message.agent } : {}),
      preview: line.trim().slice(0, CHAT_PREVIEW_LENGTH),
      ...(message.deletedAt ? { deleted: true } : {}),
    };
  }

  /**
   * One room, if the user can see it, or a 404: never a 403, which would
   * confirm that a private room exists.
   */
  public async visibleRoom(
    projectId: number,
    roomId: string,
    userId: string,
  ): Promise<ChatRoom> {
    const room = await this.rooms.findOne({ where: { id: { eq: roomId } } });
    if (!room || room.projectId !== projectId) {
      throw new NotFoundError("Room not found");
    }
    if (ChatRoomService.isJobRoom(room)) {
      throw new NotFoundError("Room not found");
    }
    if (room.personalOf && room.personalOf !== userId) {
      throw new NotFoundError("Room not found");
    }
    if (room.private && !(await this.membershipOf(room.id, userId))) {
      throw new NotFoundError("Room not found");
    }
    return room;
  }

  /**
   * A room by its id, whatever its privacy: for a caller that checks the
   * reader itself, as the file access rule does.
   */
  public async roomById(roomId: string): Promise<ChatRoom | undefined> {
    return (
      (await this.rooms.findOne({ where: { id: { eq: roomId } } })) ?? undefined
    );
  }

  public async resource(
    room: ChatRoom,
    userId: string,
  ): Promise<ChatRoomResource> {
    const roomMembers = await this.members.findMany({
      where: { roomId: { eq: room.id } },
    });
    const rosterByUser = room.directKey
      ? new Map(
          (await this.roster.of(room.projectId)).map((entry) => [
            entry.userId,
            entry.name,
          ]),
        )
      : undefined;
    const memberCount = ChatRoomService.isGeneral(room)
      ? (await this.alepha.inject(ChatAudience).readers(room.projectId)).length
      : roomMembers.length;
    return this.toResource(
      room,
      memberCount,
      userId,
      roomMembers.find((it) => it.userId === userId),
      rosterByUser,
    );
  }

  /**
   * Ids of project members who hold `chat:read`, excluding the caller (#Q5589).
   */
  public async directCandidateIds(
    projectId: number,
    callerId: string,
  ): Promise<string[]> {
    const organizationId = await this.security.organizationIdOf(projectId);
    const holders = await this.ranks.holdersOf(organizationId, "chat:read");
    return holders.filter((userId) => userId !== callerId);
  }

  /**
   * Find or create the one direct message room between `userId` and
   * `otherUserId` in `projectId` (#Q5588). Refuses self, non-members, or
   * members without `chat:read` with 404 so the call never leaks membership.
   */
  public async openDirect(
    projectId: number,
    userId: string,
    otherUserId: string,
  ): Promise<ChatRoom> {
    if (otherUserId === userId) {
      throw new NotFoundError("Member not found");
    }
    if (!(await this.security.holds(projectId, otherUserId, "chat:read"))) {
      throw new NotFoundError("Member not found");
    }
    const directKey = this.directKeyOf(userId, otherUserId);
    const existing = await this.rooms.findOne({
      where: {
        projectId: { eq: projectId },
        directKey: { eq: directKey },
      },
    });
    if (existing) {
      await this.ensureDirectMembers(existing.id, userId, otherUserId);
      if (existing.archivedAt) {
        const reopened = await this.rooms.updateById(existing.id, {
          archivedAt: null,
        } as never);
        await this.changed(reopened);
        return reopened;
      }
      return existing;
    }

    // Only a new conversation is refused: one they already have stays open to
    // both, and refuses what is written in it.
    if (await this.blocks.hasBlocked(otherUserId, userId)) {
      throw new ForbiddenError("You cannot send messages to this person");
    }

    const name = `dm-${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    let room: ChatRoom;
    let created = false;
    try {
      room = await this.rooms.create({
        projectId,
        name,
        private: true,
        directKey,
        createdBy: userId,
      });
      created = true;
    } catch (error) {
      if (error instanceof DbConflictError) {
        const raced = await this.rooms.findOne({
          where: {
            projectId: { eq: projectId },
            directKey: { eq: directKey },
          },
        });
        if (raced) {
          await this.ensureDirectMembers(raced.id, userId, otherUserId);
          return raced;
        }
      }
      throw error;
    }

    await this.ensureDirectMembers(room.id, userId, otherUserId);
    if (created) {
      await this.changed(room);
    }
    return room;
  }

  protected directKeyOf(a: string, b: string): string {
    return a < b ? `${a}:${b}` : `${b}:${a}`;
  }

  protected otherDirectUserId(
    room: ChatRoom,
    userId: string,
  ): string | undefined {
    if (!room.directKey) return undefined;
    return room.directKey.split(":").find((id) => id !== userId);
  }

  protected async ensureDirectMembers(
    roomId: string,
    userId: string,
    otherUserId: string,
  ): Promise<void> {
    for (const memberId of [userId, otherUserId]) {
      if (await this.membershipOf(roomId, memberId)) continue;
      try {
        await this.members.create({ roomId, userId: memberId });
      } catch (error) {
        if (!(error instanceof DbConflictError)) throw error;
      }
    }
  }

  public async create(
    projectId: number,
    userId: string,
    input: { name: string; private: boolean },
  ): Promise<ChatRoom> {
    await this.assertNameFree(projectId, input.name);
    // The room and its first member commit together (#Q6421): a private
    // room with no member is one nobody can open.
    const room = await this.database.transactional(async () => {
      const created = await this.rooms.create({
        projectId,
        name: input.name,
        private: input.private,
        createdBy: userId,
      });
      // The creator is the first member, of an open room as of a private
      // one.
      await this.members.create({ roomId: created.id, userId });
      return created;
    });
    await this.changed(room);
    return room;
  }

  public async rename(
    projectId: number,
    roomId: string,
    userId: string,
    name: string,
  ): Promise<ChatRoom> {
    const room = await this.visibleRoom(projectId, roomId, userId);
    if (room.personalOf || ChatRoomService.isJobRoom(room)) {
      throw new BadRequestError("A personal assistant room cannot be renamed");
    }
    if (room.directKey) {
      throw new BadRequestError("A direct message room cannot be renamed");
    }
    this.assertNotGeneral(room, "rename");
    await this.assertManages(room, userId);
    if (room.name === name) {
      return room;
    }
    await this.assertNameFree(projectId, name);
    const renamed = await this.rooms.updateById(room.id, { name });
    await this.changed(renamed);
    // A notification channel named after the room follows it (#Q4187).
    await this.alepha
      .inject(ChannelRoomRegistry)
      .renamed(projectId, room.id, room.name, name);
    return renamed;
  }

  public async setArchived(
    projectId: number,
    roomId: string,
    userId: string,
    archived: boolean,
  ): Promise<ChatRoom> {
    const room = await this.visibleRoom(projectId, roomId, userId);
    if (room.personalOf || ChatRoomService.isJobRoom(room)) {
      throw new BadRequestError("A personal assistant room cannot be archived");
    }
    if (room.directKey) {
      throw new BadRequestError("A direct message room cannot be archived");
    }
    this.assertNotGeneral(room, archived ? "archive" : "unarchive");
    await this.assertManages(room, userId);
    const updated = await this.rooms.updateById(room.id, {
      archivedAt: archived ? this.dateTime.nowISOString() : null,
    } as never);
    await this.changed(updated);
    return updated;
  }

  /**
   * Permanently delete a room and all of its child rows and attachments
   * (#Q5652). Refuses personal assistant rooms, direct message rooms, and the
   * default `#general` room. Resolves the audience before deleting memberships
   * so connected members receive `room.changed` and drop the room immediately.
   *
   * The extracts its mentions put in the inboxes and the events go with it
   * (#Q6212): before the room, outside its transaction, so an open inbox told
   * of it reads the cleared rows, then once more for a mention recorded while
   * the room was being deleted.
   */
  public async delete(
    projectId: number,
    roomId: string,
    userId: string,
  ): Promise<void> {
    const room = await this.visibleRoom(projectId, roomId, userId);
    if (room.personalOf || ChatRoomService.isJobRoom(room)) {
      throw new BadRequestError("A personal assistant room cannot be deleted");
    }
    if (room.directKey) {
      throw new BadRequestError("A direct message room cannot be deleted");
    }
    this.assertNotGeneral(room, "delete");
    await this.assertManages(room, userId);

    const audience = await this.alepha.inject(ChatAudience).of(room);
    const notifier = this.alepha.inject(ChatMentionNotifier);
    const written = await this.messages.findMany({
      where: { roomId: { eq: room.id } },
      columns: ["id"],
    });
    await notifier.forgetAll(written.map((it) => it.id));

    const messageIds = await this.database.transactional(async () => {
      const carrying = await this.messages.findMany({
        where: { roomId: { eq: room.id } },
        columns: ["id", "attachments"],
      });
      const fileIds = carrying.flatMap((it) => it.attachments ?? []);
      if (fileIds.length > 0) {
        await this.database.afterCommit(async () => {
          await this.files.deleteFiles(fileIds, {
            bucket: ChatBuckets.ATTACHMENT_BUCKET,
          });
        });
      }
      await this.reactions.deleteMany({ roomId: { eq: room.id } });
      await this.mentions.deleteMany({ roomId: { eq: room.id } });
      await this.pendingCalls.deleteMany({ roomId: { eq: room.id } });
      await this.wakes.deleteMany({ roomId: { eq: room.id } });
      await this.cardAnswers.deleteMany({ roomId: { eq: room.id } });
      await this.turnCalls.deleteMany({ roomId: { eq: room.id } });
      await this.credentials.deleteMany({ roomId: { eq: room.id } });
      await this.sessions.deleteMany({ roomId: { eq: room.id } });
      await this.members.deleteMany({ roomId: { eq: room.id } });
      await this.messages.deleteMany({ roomId: { eq: room.id } });
      await this.rooms.deleteById(room.id);
      return carrying.map((it) => it.id);
    });
    await notifier.forgetAll(messageIds);

    await this.alepha.inject(ChatLive).send(audience, {
      type: "room.changed",
      projectId: room.projectId,
      roomId: room.id,
    });
  }

  public async join(
    projectId: number,
    roomId: string,
    userId: string,
  ): Promise<ChatRoom> {
    const room = await this.visibleRoom(projectId, roomId, userId);
    if (room.private) {
      // Only reachable by a member, who is already in.
      return room;
    }
    if (!(await this.membershipOf(room.id, userId))) {
      await this.members.create({ roomId: room.id, userId });
      await this.changed(room);
    }
    return room;
  }

  public async leave(
    projectId: number,
    roomId: string,
    userId: string,
  ): Promise<void> {
    const room = await this.visibleRoom(projectId, roomId, userId);
    if (room.personalOf || ChatRoomService.isJobRoom(room)) {
      throw new BadRequestError("A personal assistant room cannot be left");
    }
    if (room.directKey) {
      throw new BadRequestError("A direct message room cannot be left");
    }
    this.assertNotGeneral(room, "leave");
    await this.members.deleteMany({
      roomId: { eq: room.id },
      userId: { eq: userId },
    });
    // The one who left is told too: their list drops the private room.
    await this.changed(room, [userId]);
  }

  public async invite(
    projectId: number,
    roomId: string,
    userId: string,
    inviteeId: string,
  ): Promise<void> {
    const room = await this.visibleRoom(projectId, roomId, userId);
    if (room.personalOf || ChatRoomService.isJobRoom(room)) {
      throw new BadRequestError(
        "Nobody can be invited into a personal assistant room",
      );
    }
    if (room.directKey) {
      throw new BadRequestError(
        "Nobody can be invited into a direct message room",
      );
    }
    if (!room.private) {
      throw new BadRequestError(
        "An open room needs no invite: every project member can join it",
      );
    }
    // Somebody who cannot read chat in this project cannot be put in a room:
    // the same 404 as an unknown user, so the call reveals nobody.
    if (!(await this.security.holds(projectId, inviteeId, "chat:read"))) {
      throw new NotFoundError("Member not found");
    }
    if (!(await this.membershipOf(room.id, inviteeId))) {
      await this.members.create({ roomId: room.id, userId: inviteeId });
      await this.changed(room);
    }
  }

  public async remove(
    projectId: number,
    roomId: string,
    userId: string,
    memberId: string,
  ): Promise<void> {
    const room = await this.visibleRoom(projectId, roomId, userId);
    if (room.directKey) {
      throw new BadRequestError(
        "Nobody can be removed from a direct message room",
      );
    }
    if (!room.private) {
      throw new BadRequestError(
        "Nobody is removed from an open room: a member leaves it",
      );
    }
    await this.assertManages(room, userId);
    await this.members.deleteMany({
      roomId: { eq: room.id },
      userId: { eq: memberId },
    });
    await this.changed(room, [memberId]);
  }

  /**
   * Tell the people who see the room, and `also` those who just stopped
   * seeing it, that its list entry or its members changed: their pages
   * read the room list again. A hint, as every frame.
   */
  protected async changed(room: ChatRoom, also: string[] = []): Promise<void> {
    const audience = await this.alepha.inject(ChatAudience).of(room);
    await this.alepha.inject(ChatLive).send([...audience, ...also], {
      type: "room.changed",
      projectId: room.projectId,
      roomId: room.id,
    });
  }

  public async membersOf(
    projectId: number,
    roomId: string,
    userId: string,
  ): Promise<
    Array<{ userId: string; joinedAt: string; name?: string; label?: string }>
  > {
    const room = await this.visibleRoom(projectId, roomId, userId);
    const [rows, roster] = await Promise.all([
      this.members.findMany({
        where: { roomId: { eq: room.id } },
        orderBy: [{ column: "joinedAt", direction: "asc" }],
      }),
      this.roster.of(projectId),
    ]);
    if (ChatRoomService.isGeneral(room)) {
      // Every project member who reads chat (#Q5757): a row there only
      // holds their read state, and says since when they were in the room.
      const readers = await this.alepha.inject(ChatAudience).readers(projectId);
      const since = new Map(rows.map((row) => [row.userId, row.joinedAt]));
      return readers
        .map((readerId) => {
          const entry = roster.find((it) => it.userId === readerId);
          return {
            userId: readerId,
            joinedAt: since.get(readerId) ?? room.createdAt,
            ...(entry ? { name: entry.name, label: entry.label } : {}),
          };
        })
        .sort((a, b) => a.joinedAt.localeCompare(b.joinedAt));
    }
    return rows.map((row) => {
      const entry = roster.find((it) => it.userId === row.userId);
      return {
        userId: row.userId,
        joinedAt: row.joinedAt,
        ...(entry ? { name: entry.name, label: entry.label } : {}),
      };
    });
  }

  /**
   * The agents that have answered in a room (#Q4268), for its members panel:
   * one per handle, `@lore` and the project's own, a deleted agent still
   * named as its answers are. Visible to whoever sees the room.
   */
  public async agentsOf(
    projectId: number,
    roomId: string,
    userId: string,
  ): Promise<ChatRoomBotResource[]> {
    const room = await this.visibleRoom(projectId, roomId, userId);
    const rows = await this.messages.findMany({
      where: {
        roomId: { eq: room.id },
        agent: { isNotNull: true },
        deletedAt: { isNull: true },
      },
      columns: ["agent", "agentId"],
      distinct: ["agent", "agentId"],
    });
    const ids = [
      ...new Set(rows.flatMap((row) => (row.agentId ? [row.agentId] : []))),
    ];
    const agents = ids.length
      ? await this.agents.findMany(
          {
            where: { id: { inArray: ids } },
            columns: ["id", "name", "handle", "sprite"],
          },
          { force: true },
        )
      : [];
    const agentById = new Map(agents.map((agent) => [agent.id, agent]));
    const seen = new Set<string>();
    const out: ChatRoomBotResource[] = [];
    for (const row of rows) {
      const key = row.agentId ?? row.agent!;
      if (seen.has(key)) continue;
      seen.add(key);
      const agent = row.agentId ? agentById.get(row.agentId) : undefined;
      out.push({
        handle: row.agent!,
        ...(row.agentId ? { agentId: row.agentId } : {}),
        ...(agent ? { name: agent.name } : {}),
        ...(agent ? { sprite: BotSprites.ofRow(agent) } : {}),
      });
    }
    return out.sort((a, b) =>
      (a.name ?? a.handle).localeCompare(b.name ?? b.handle),
    );
  }

  /**
   * A member who leaves the project leaves every room of it. Their direct
   * rooms are archived so the remaining member keeps reading history while
   * nobody can write (#Q5588).
   */
  public async leaveProject(projectId: number, userId: string): Promise<void> {
    const rooms = await this.rooms.findMany({
      where: { projectId: { eq: projectId } },
    });
    if (rooms.length === 0) {
      return;
    }
    const now = this.dateTime.nowISOString();
    const archivedDirect: ChatRoom[] = [];
    for (const room of rooms) {
      if (
        room.directKey &&
        room.directKey.split(":").includes(userId) &&
        !room.archivedAt
      ) {
        const updated = await this.rooms.updateById(room.id, {
          archivedAt: now,
        });
        archivedDirect.push(updated);
      }
    }
    await this.members.deleteMany({
      roomId: { inArray: rooms.map((room) => room.id) },
      userId: { eq: userId },
    });
    for (const room of archivedDirect) {
      await this.changed(room);
    }
  }

  public async membershipOf(roomId: string, userId: string) {
    return this.members.findOne({
      where: { roomId: { eq: roomId }, userId: { eq: userId } },
    });
  }

  /**
   * `chat:manage`, or the room's creator. A 403 is safe here: the caller
   * already sees the room, so it confirms nothing.
   */
  /**
   * Order the project's rooms (#E161): each listed room takes its index as
   * its position. The action is gated on chat:manage. A room the caller
   * cannot see (a private room they are not in) is not theirs to place, so
   * an id outside the project's visible rooms is refused, not guessed at.
   */
  public async reorder(
    projectId: number,
    userId: string,
    roomIds: string[],
  ): Promise<void> {
    const visibleList = await this.visibleRooms(projectId, userId);
    const visible = new Map(visibleList.map((room) => [room.id, room]));
    if (new Set(roomIds).size !== roomIds.length) {
      throw new BadRequestError("A room is listed twice");
    }
    const unknown = roomIds.find((id) => !visible.has(id));
    if (unknown) {
      throw new NotFoundError(`No room '${unknown}' in this project`);
    }
    const direct = roomIds.find((id) => visible.get(id)?.direct);
    if (direct) {
      throw new BadRequestError("Direct message rooms cannot be reordered");
    }
    // One write per room: a project has tens of rooms. In order, so a write
    // that fails leaves a prefix placed and the rest where they were.
    for (const [position, id] of roomIds.entries()) {
      // In the project: every id was checked against its visible rooms.
      await this.rooms.updateById(id, { position });
    }
  }

  protected async assertManages(room: ChatRoom, userId: string): Promise<void> {
    if (room.createdBy === userId) {
      return;
    }
    if (await this.security.holds(room.projectId, userId, "chat:manage")) {
      return;
    }
    throw new ForbiddenError(
      "Only the room's creator, or a rank with chat:manage, can do this",
    );
  }

  protected async assertNameFree(
    projectId: number,
    name: string,
  ): Promise<void> {
    const taken = await this.rooms.findOne({
      where: { projectId: { eq: projectId }, name: { eq: name } },
    });
    if (taken) {
      throw new ConflictError(`A room named '${name}' already exists`);
    }
  }

  protected toResource(
    room: ChatRoom,
    memberCount: number,
    userId: string,
    mine?: { notifyLevel: "mentions" | "muted" },
    rosterByUser?: Map<string, string>,
  ): ChatRoomResource {
    const otherUserId = this.otherDirectUserId(room, userId);
    const otherHandle = otherUserId
      ? rosterByUser?.get(otherUserId)
      : undefined;
    return {
      id: room.id,
      projectId: room.projectId,
      name: room.name,
      private: room.private,
      ...(room.archivedAt ? { archivedAt: room.archivedAt } : {}),
      ...(room.createdBy ? { createdBy: room.createdBy } : {}),
      createdAt: room.createdAt,
      ...(room.position !== undefined ? { position: room.position } : {}),
      memberCount,
      joined: !!mine || ChatRoomService.isGeneral(room),
      ...(ChatRoomService.isGeneral(room) ? { isDefault: true } : {}),
      ...(mine ? { notifyLevel: mine.notifyLevel } : {}),
      ...(otherUserId
        ? {
            direct: {
              userId: otherUserId,
              ...(otherHandle ? { handle: otherHandle } : {}),
            },
          }
        : {}),
    };
  }
}
