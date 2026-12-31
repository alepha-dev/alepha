import {
  AgentJobs,
  ContentFilter,
  JobKeyService,
  LorePermissions,
  ProjectRoster,
  ProjectSecurityService,
  UserBlockService,
} from "@lore/core/api";
import { BotSprites, CardFormat, CardText } from "@lore/core/schemas";
import { $inject, Alepha, z } from "alepha";
import { FileService } from "alepha/api/files";
import { BackgroundTaskProvider } from "alepha/background";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import {
  $repository,
  DatabaseProvider,
  DbConflictError,
  sql,
} from "alepha/orm";
import { $rateLimit } from "alepha/rate-limit";
import { SecurityProvider, type UserAccountToken } from "alepha/security";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  TooManyRequestsError,
} from "alepha/server";

import { ChatReplyQuote } from "../../schemas/ChatReplyQuote.ts";
import { bots } from "../entities/bots.ts";
import { chatMentions } from "../entities/chatMentions.ts";
import { type ChatMessage, chatMessages } from "../entities/chatMessages.ts";
import { chatReactions } from "../entities/chatReactions.ts";
import { chatRoomMembers } from "../entities/chatRoomMembers.ts";
import { type ChatRoom, chatRooms } from "../entities/chatRooms.ts";
import type { ChatMessageResource } from "../schemas/chatMessageResourceSchema.ts";
import type { ChatServerFrame } from "../schemas/chatServerFrameSchema.ts";
import { BotEngine, type BotEngineResolved } from "./BotEngine.ts";
import { BotRunner } from "./BotRunner.ts";
import { ChatAudience } from "./ChatAudience.ts";
import { ChatBuckets } from "./ChatBuckets.ts";
import {
  type ChatCardAnswerReads,
  ChatCardService,
} from "./ChatCardService.ts";
import { ChatHostSessions } from "./ChatHostSessions.ts";
import { ChatLive } from "./ChatLive.ts";
import { ChatMentionNotifier } from "./ChatMentionNotifier.ts";
import { ChatMentionParser } from "./ChatMentionParser.ts";
import { ChatRoomService } from "./ChatRoomService.ts";

/**
 * The messages of Chat (#E161, #Q3926): write, page, edit, delete, read
 * state, and the live frame each write sends.
 *
 * Every call names a room through {@link ChatRoomService.visibleRoom}, so a
 * private room the caller is not in is a 404 here as everywhere. Frames go
 * to {@link ChatAudience}, read at send time.
 */
export class ChatMessageService {
  /**
   * The newest page a list returns when it asks for no size.
   */
  public static readonly PAGE = 50;

  /**
   * Lower than every UUIDv7, valid as a `uuid` on Postgres.
   */
  protected static readonly NIL = "00000000-0000-0000-0000-000000000000";

  /**
   * How long the work after a send (frames, the agent's start) may take,
   * once the sender has their answer.
   */
  protected static readonly AFTER_SEND_MS = 30_000;

  protected readonly messages = $repository(chatMessages);
  protected readonly mentions = $repository(chatMentions);
  protected readonly reactions = $repository(chatReactions);
  protected readonly agents = $repository(bots);
  protected readonly files = $inject(FileService);
  protected readonly alepha = $inject(Alepha);
  protected readonly roomMembers = $repository(chatRoomMembers);
  protected readonly roomRows = $repository(chatRooms);
  protected readonly rooms = $inject(ChatRoomService);
  protected readonly audience = $inject(ChatAudience);
  protected readonly live = $inject(ChatLive);
  protected readonly log = $logger();
  protected readonly parser = $inject(ChatMentionParser);
  protected readonly roster = $inject(ProjectRoster);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly auth = $inject(SecurityProvider);
  protected readonly database = $inject(DatabaseProvider);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly background = $inject(BackgroundTaskProvider);
  protected readonly engine = $inject(BotEngine);
  protected readonly agentJobs = $inject(AgentJobs);
  protected readonly hostSessions = $inject(ChatHostSessions);
  protected readonly jobKeys = $inject(JobKeyService);
  protected readonly filter = $inject(ContentFilter);
  protected readonly blocks = $inject(UserBlockService);

  /**
   * A person's sends, counted per member: 30 a minute. A conversation never
   * comes near it; a script stuck in a loop does. The agent's messages are
   * written by the server and not counted.
   */
  protected readonly sendLimit = $rateLimit({
    name: "chat:send",
    limit: 30,
    window: [1, "minute"],
    key: (userId: string) => userId,
  });

  /**
   * Post a member's message. `idempotencyKey` (#Q5199) names this message
   * across its retries: a page whose request reached the server but whose
   * answer was lost on the network sends it again with the same key, and
   * gets the stored message back, the same id, with nothing written,
   * notified or started a second time.
   *
   * `reply` (#Q5991) names the message of this room it answers, and whether
   * it pings who wrote it ({@link pingOf}).
   *
   * `answering` is set when the message is the answer to a bot's card
   * (#Q5995): what `ChatCardService.answer` read of the room, not read again,
   * and no open card is looked for, since that one was just closed.
   */
  public async send(
    projectId: number,
    roomId: string,
    userId: string,
    body: string,
    attachments: string[] = [],
    user?: UserAccountToken,
    idempotencyKey?: string,
    reply?: { to: string; ping: boolean },
    answering?: ChatCardAnswerReads,
  ): Promise<{ message: ChatMessageResource; mentioned: string[] }> {
    const room =
      answering?.room ??
      (await this.rooms.visibleRoom(projectId, roomId, userId));
    this.assertOpenForWrites(room);
    await this.assertNotBlocked(room, userId);
    if (!body.trim() && attachments.length === 0) {
      throw new BadRequestError("A message needs words or a file");
    }
    await this.assertAllowed(body);
    const [replay] = await Promise.all([
      idempotencyKey
        ? this.sentWith(room.id, userId, idempotencyKey)
        : Promise.resolve(undefined),
      this.assertOwnUploads(attachments, userId),
    ]);
    // Checked before the rate limit: a retry is not a new message.
    if (replay) {
      return replay;
    }

    // Read in parallel (#Q4112) so the sender does not wait for sequential
    // database and rate-limit round trips.
    const [limited, membership, audience, roster, ownAgents, original] =
      await Promise.all([
        this.sendLimit.consume(userId),
        this.rooms.membershipOf(room.id, userId),
        answering?.audience ?? this.audience.of(room),
        answering?.roster ?? this.roster.of(room.projectId),
        answering?.bots ??
          this.agents.findMany({
            where: {
              projectId: { eq: room.projectId },
              // A built-in's override row (#E240) is not a project bot.
              builtin: { eq: false },
            },
          }),
        // Another room's message is a 404, as everywhere.
        reply ? this.messageIn(room, reply.to) : Promise.resolve(undefined),
      ]);
    if (original?.deletedAt) {
      throw new ConflictError("The message you reply to was deleted");
    }
    if (!limited.allowed) {
      throw new TooManyRequestsError(
        "Too many messages: at most 30 a minute. Wait a moment and send again.",
      );
    }

    const ownByHandle = new Map(
      ownAgents
        .filter((it) => it.handle)
        .map((it) => [it.handle!.toLowerCase(), it]),
    );
    const candidateHandles = [...new Set(["lore", ...ownByHandle.keys()])];
    const allowedSet = new Set(audience);
    const parsedAll = this.parser.parse(
      body,
      roster.filter((it) => allowedSet.has(it.userId)),
      candidateHandles,
    );
    const canUseAi = Boolean(
      user &&
      this.auth.checkUserPermission(user, LorePermissions.AI_CHAT).isAuthorized,
    );
    const ping =
      original && reply?.ping
        ? this.pingOf(room, original, userId, {
            audience: allowedSet,
            bots: ownAgents,
            named: parsedAll.agents,
          })
        : {};
    const activeAgents: string[] = [];
    // The engine of each: the run after the response starts with it.
    const engines = new Map<string, BotEngineResolved>();
    const refusedAgents: Array<{
      handle: string;
      agent?: (typeof ownAgents)[number];
      reason: string;
    }> = [];
    for (const handle of ping.agent ? [ping.agent] : parsedAll.agents) {
      const agentRow = handle === "lore" ? undefined : ownByHandle.get(handle);
      if (handle !== "lore" && !agentRow) {
        continue;
      }
      let reason: string = ChatHostSessions.NEEDS_AI_CHAT;
      if (canUseAi) {
        // Only a member's own conversation with a bot has a machine picked
        // for it (#Q6746).
        const resolved = room.personalOf
          ? await this.engine.ofSession(room, userId, agentRow)
          : await this.engine.of(room.projectId, agentRow);
        if (resolved.ok) {
          activeAgents.push(handle);
          engines.set(handle, resolved);
          continue;
        }
        reason = resolved.reason;
      }
      // A sender who may not talk to bots is told so in the room (#Q5906),
      // as when the project has no engine: a named bot never stays silent.
      if (this.agentJobs.available) {
        refusedAgents.push({ handle, agent: agentRow, reason });
      }
    }
    const parsed = {
      // One row a member: unread mentions are counted by joining them.
      userIds: [
        ...new Set([
          ...parsedAll.userIds,
          ...(ping.userId ? [ping.userId] : []),
        ]),
      ],
      agents: activeAgents,
      references: parsedAll.references,
    };
    const agentIds = new Map(
      ownAgents
        .filter((it) => it.handle)
        .map((it) => [it.handle!.toLowerCase(), it.id]),
    );
    let message: ChatMessage;
    try {
      message = await this.messages.create({
        roomId: room.id,
        authorId: userId,
        body,
        references: parsed.references,
        ...(attachments.length ? { attachments } : {}),
        ...(idempotencyKey ? { idempotencyKey } : {}),
        ...(original
          ? {
              replyToId: original.id,
              replyPing:
                !!ping.userId ||
                (!!ping.agent && activeAgents.includes(ping.agent)),
            }
          : {}),
      });
    } catch (error) {
      // Two requests of one retry raced past the lookup above: the unique
      // index let one insert, and this one answers what it stored.
      if (idempotencyKey && error instanceof DbConflictError) {
        const stored = await this.sentWith(room.id, userId, idempotencyKey);
        if (stored) {
          return stored;
        }
      }
      throw error;
    }
    await Promise.all([
      this.mentions.createMany([
        ...parsed.userIds.map((mentioned) => ({
          messageId: message.id,
          roomId: message.roomId,
          userId: mentioned,
        })),
        ...parsed.agents.map((agent) => ({
          messageId: message.id,
          roomId: message.roomId,
          agent,
          ...(agentIds.has(agent) ? { agentId: agentIds.get(agent)! } : {}),
        })),
      ]),
      // Writing in an open room joins it, and the author has read what they
      // wrote: the read state and the notify level live on the membership
      // row. A private room's writer is already in it.
      membership
        ? !membership.lastReadMessageId ||
          membership.lastReadMessageId < message.id
          ? this.roomMembers.updateById(membership.id, {
              lastReadMessageId: message.id,
            })
          : undefined
        : this.roomMembers.create({
            roomId: room.id,
            userId,
            lastReadMessageId: message.id,
          }),
    ]);

    // A reply to a bot answers its open input card (#E249), before the
    // bot's next turn reads the room.
    if (user && !answering && parsed.agents.length > 0) {
      const agent = parsed.agents[0]!;
      await this.alepha
        .inject(ChatCardService)
        .closeByTypedReply(
          room,
          user,
          agent,
          body.replace(new RegExp(`@${agent}\\b`, "gi"), ""),
          { audience, roster },
        );
    }
    // A message stored just now has no reaction, and its mentions are known.
    const [resource] =
      original || attachments.length > 0
        ? await this.decorate([message])
        : [
            this.toResource(message, {
              mentions: parsed.userIds,
              reactions: [],
              attachments: [],
            }),
          ];
    // The sender's answer is the stored message. The frames to every reader
    // and the `@lore` run (#Q3930) go after the response, in this order, so
    // the agent's answer never reaches a reader before the message it answers.
    // Own signal: the request's is aborted when the sender's tab closes,
    // and the room must hear of a message that was stored.
    const joined = !membership;
    // Who was named and is away hears of it (#Q3931). In a direct message
    // room every message is addressed to the other member (#Q5588). The
    // same members get the chime (#Q5651), the author never.
    const directRecipient = room.directKey
      ?.split(":")
      .find((id) => id !== userId);
    const notifyRecipients =
      directRecipient && allowedSet.has(directRecipient)
        ? [...new Set([...parsed.userIds, directRecipient])]
        : parsed.userIds;
    const chimeCandidates = notifyRecipients.filter((id) => id !== userId);
    this.background.defer(() =>
      this.alepha.context.run(
        async () => {
          if (joined) {
            await this.live.send(audience, {
              type: "room.changed",
              projectId,
              roomId: room.id,
            });
          }
          await this.sendWithChime(
            room.id,
            audience,
            {
              type: "message.created",
              projectId,
              roomId: room.id,
              message: resource!,
            },
            await this.withoutBlockers(userId, chimeCandidates),
          );
          // Only a member's message starts a run: an agent's never reaches
          // `send`.
          if (user && parsed.agents.length > 0) {
            const handle = parsed.agents[0]!;
            await this.alepha.inject(BotRunner).start(room, message, user, {
              handle,
              agent: handle === "lore" ? undefined : ownByHandle.get(handle),
              resolved: engines.get(handle),
              roster,
            });
          } else if (user && refusedAgents.length > 0) {
            const first = refusedAgents[0]!;
            await this.hostSessions.reportNoEngine(
              room,
              { handle: first.handle, agent: first.agent },
              user.id,
              first.reason,
            );
          }
        },
        { signal: AbortSignal.timeout(ChatMessageService.AFTER_SEND_MS) },
      ),
    );
    this.alepha
      .inject(ChatMentionNotifier)
      .notify(room, message, userId, notifyRecipients);
    return { message: resource!, mentioned: parsed.userIds };
  }

  /**
   * Refuse a member's text holding a word the instance blocks (#Q6165).
   */
  public async assertAllowed(body: string): Promise<void> {
    await this.filter.assertAllowed(body);
  }

  /**
   * A direct message is refused between two people one of whom blocked the
   * other (#Q6166). The one who was blocked is told no more than that it
   * does not go through.
   */
  protected async assertNotBlocked(
    room: ChatRoom,
    userId: string,
  ): Promise<void> {
    const other = room.directKey?.split(":").find((id) => id !== userId);
    if (!other) return;
    const blockers = await this.blocks.between(userId, other);
    if (blockers.has(userId)) {
      throw new ForbiddenError(
        "You blocked this person. Unblock them to write to them.",
      );
    }
    if (blockers.has(other)) {
      throw new ForbiddenError("You cannot send messages to this person");
    }
  }

  /**
   * Nobody hears the chime of somebody they blocked (#Q6166). What reaches
   * their inbox is `MentionEvents`' to stop. A failed read chimes nobody: the
   * message must still reach the room (see {@link sendWithChime}).
   */
  protected async withoutBlockers(
    authorId: string,
    userIds: string[],
  ): Promise<string[]> {
    try {
      const blockers = await this.blocks.blockersOf(authorId, userIds);
      return userIds.filter((id) => !blockers.has(id));
    } catch (error) {
      this.log.warn("Blocks unread; sent without a chime", { authorId, error });
      return [];
    }
  }

  /**
   * Who a reply pings (#Q5991): the member who wrote the original, as an
   * `@mention` of them would, or its bot, matched by its row and not by its
   * name. Nobody for a reply to oneself, to a removed member or to somebody
   * who no longer sees the room; not a direct message's other member, whom
   * every message notifies already; and not the bot when the text names one,
   * since a message starts one bot at most.
   */
  protected pingOf(
    room: ChatRoom,
    original: ChatMessage,
    userId: string,
    context: {
      audience: ReadonlySet<string>;
      bots: ReadonlyArray<{ id: string; handle?: string }>;
      named: string[];
    },
  ): { userId?: string; agent?: string } {
    if (original.agent) {
      if (context.named.length > 0) return {};
      const agent = original.agentId
        ? context.bots
            .find((it) => it.id === original.agentId)
            ?.handle?.toLowerCase()
        : original.agent === "lore"
          ? "lore"
          : undefined;
      return agent ? { agent } : {};
    }
    const author = original.authorId;
    return author &&
      author !== userId &&
      !room.directKey &&
      context.audience.has(author)
      ? { userId: author }
      : {};
  }

  /**
   * Send a message frame to the room's audience, with `chime: true` on the
   * copy for each candidate in it whose membership of the room is not muted
   * (#Q5651). A candidate with no membership row is not muted, as for the
   * mention notifier. Nothing is read when there is no candidate, so a
   * message that names nobody costs no query, and a member never learns
   * another's mute setting: each copy says only whether its reader chimes.
   */
  protected async sendWithChime(
    roomId: string,
    audience: string[],
    frame: ChatServerFrame & {
      type: "message.created" | "message.updated";
    },
    candidates: string[],
  ): Promise<void> {
    const reachable = candidates.filter((id) => audience.includes(id));
    if (reachable.length === 0) {
      await this.live.send(audience, frame);
      return;
    }
    let muted: Set<string>;
    try {
      muted = new Set(
        (
          await this.roomMembers.findMany({
            where: {
              roomId: { eq: roomId },
              userId: { inArray: reachable },
              notifyLevel: { eq: "muted" },
            },
            columns: ["userId"],
          })
        ).map((it) => it.userId),
      );
    } catch (error) {
      // The chime is a nicety and the frame is not: a failed read sends the
      // message to everyone, without a chime.
      this.log.warn("Chat chime recipients unread; sent without a chime", {
        roomId,
        error,
      });
      await this.live.send(audience, frame);
      return;
    }
    const chimed = new Set(reachable.filter((id) => !muted.has(id)));
    const silent = audience.filter((id) => !chimed.has(id));
    if (silent.length > 0) {
      await this.live.send(silent, frame);
    }
    if (chimed.size > 0) {
      await this.live.send([...chimed], { ...frame, chime: true });
    }
  }

  /**
   * The message `userId` already posted in `roomId` under `key` (#Q5199),
   * as a send answers it, or `undefined`. A replay names nobody: whoever
   * it mentioned was told when it was first stored.
   */
  protected async sentWith(
    roomId: string,
    userId: string,
    key: string,
  ): Promise<
    { message: ChatMessageResource; mentioned: string[] } | undefined
  > {
    const stored = await this.messages.findOne({
      where: {
        roomId: { eq: roomId },
        authorId: { eq: userId },
        idempotencyKey: { eq: key },
      },
    });
    if (!stored) {
      return undefined;
    }
    const [resource] = await this.decorate([stored]);
    return { message: resource!, mentioned: [] };
  }

  /**
   * The room, when `userId` may read its messages: `chat:read` with Chat on
   * for a team room, `project:read` for their own bot conversation, Chat on
   * or off, and `machine:read` for a `Job` session. What
   * {@link ChatRoomService.visibleRoom} alone does not check.
   */
  public async readableRoom(
    projectId: number,
    roomId: string,
    userId: string,
  ): Promise<ChatRoom> {
    const rawRoom = await this.rooms.roomById(roomId);
    if (!rawRoom || rawRoom.projectId !== projectId) {
      throw new NotFoundError("Room not found");
    }
    if (ChatRoomService.isJobRoom(rawRoom)) {
      await this.security.assertCapability(projectId, "prompts");
      if (!(await this.security.holds(projectId, userId, "machine:read"))) {
        throw new ForbiddenError(
          "Reading Job sessions requires the machine:read permission",
        );
      }
      return rawRoom;
    } else if (rawRoom.personalOf) {
      // A personal bot room is the bot's, not Chat's (#Q5697): a member reads
      // their own with `project:read`, whether or not Chat is on.
      if (!(await this.security.holds(projectId, userId, "project:read"))) {
        throw new ForbiddenError(
          "Reading a bot conversation requires the project:read permission",
        );
      }
      return await this.rooms.visibleRoom(projectId, roomId, userId);
    } else {
      await this.security.assertCapability(projectId, "chat");
      if (!(await this.security.holds(projectId, userId, "chat:read"))) {
        throw new ForbiddenError(
          "Reading chat messages requires the chat:read permission",
        );
      }
      return await this.rooms.visibleRoom(projectId, roomId, userId);
    }
  }

  /**
   * One page, newest first, older than `before` when given. Keyset on the
   * `(room_id, id)` index: a UUIDv7 is ordered by time.
   */
  public async list(
    projectId: number,
    roomId: string,
    userId: string,
    options: { before?: string; limit?: number } = {},
  ): Promise<{ items: ChatMessageResource[]; hasMore: boolean }> {
    const room = await this.readableRoom(projectId, roomId, userId);
    const limit = options.limit ?? ChatMessageService.PAGE;
    const rows = await this.messages.findMany({
      where: {
        roomId: { eq: room.id },
        ...(options.before ? { id: { lt: options.before } } : {}),
      },
      orderBy: [{ column: "id", direction: "desc" }],
      limit: limit + 1,
    });
    const page = rows.slice(0, limit);
    return {
      items: await this.decorate(page),
      hasMore: rows.length > limit,
    };
  }

  /**
   * An author edits their own message. Returns the members the edit
   * mentions for the first time, so a notification is sent once per member.
   */
  public async edit(
    projectId: number,
    roomId: string,
    messageId: string,
    userId: string,
    body: string,
  ): Promise<{ message: ChatMessageResource; mentioned: string[] }> {
    const room = await this.rooms.visibleRoom(projectId, roomId, userId);
    this.assertOpenForWrites(room);
    const message = await this.messageIn(room, messageId);
    if (message.authorId !== userId) {
      throw new ForbiddenError("Only its author edits a message");
    }
    if (message.deletedAt) {
      throw new ConflictError("A deleted message cannot be edited");
    }
    await this.assertNotBlocked(room, userId);
    await this.assertAllowed(body);

    const before = new Set(
      (
        await this.mentions.findMany({
          where: { messageId: { eq: message.id } },
        })
      ).flatMap((it) => (it.userId ? [it.userId] : [])),
    );
    const parsed = await this.parse(room, body);
    // A reply's ping is not in its text (#Q5991): it stays, already told.
    if (message.replyToId && message.replyPing) {
      const pinged = (
        await this.messages.findOne({
          where: { id: { eq: message.replyToId } },
        })
      )?.authorId;
      if (pinged && before.has(pinged) && !parsed.userIds.includes(pinged)) {
        parsed.userIds.push(pinged);
      }
    }
    // The text and its mentions commit together (#Q6421).
    const updated = await this.database.transactional(async () => {
      const row = await this.messages.updateById(message.id, {
        body,
        references: parsed.references,
        editedAt: this.dateTime.nowISOString(),
      });
      await this.mentions.deleteMany({ messageId: { eq: message.id } });
      await this.writeMentions(row, parsed.userIds);
      return row;
    });

    const [resource] = await this.decorate([updated]);
    const added = parsed.userIds.filter((id) => !before.has(id));
    // Chimes for the members named for the first time (#Q5651). A direct
    // message's other member chimed when it was sent: an edit never chimes
    // them again.
    const partner = room.directKey?.split(":").find((id) => id !== userId);
    await this.sendWithChime(
      room.id,
      await this.audience.of(room),
      {
        type: "message.updated",
        projectId,
        roomId: room.id,
        message: resource!,
      },
      await this.withoutBlockers(
        userId,
        added.filter((id) => id !== userId && id !== partner),
      ),
    );
    // An edit tells only the members it names for the first time.
    this.alepha
      .inject(ChatMentionNotifier)
      .notify(room, updated, userId, added);
    return { message: resource!, mentioned: added };
  }

  /**
   * An author deletes their own message; `chat:manage` deletes any. The row
   * stays and loses its body, so the conversation does not shift.
   */
  public async remove(
    projectId: number,
    roomId: string,
    messageId: string,
    userId: string,
  ): Promise<void> {
    const room = await this.rooms.visibleRoom(projectId, roomId, userId);
    const message = await this.messageIn(room, messageId);
    if (
      message.authorId !== userId &&
      !(await this.security.holds(projectId, userId, "chat:manage"))
    ) {
      throw new ForbiddenError(
        "Only its author, or a rank with chat:manage, deletes a message",
      );
    }
    await this.erase(room, message);
  }

  /**
   * Empty a message for good, whoever wrote it, and say so in its room. The
   * caller checked who asks.
   */
  public async erase(room: ChatRoom, message: ChatMessage): Promise<void> {
    if (message.deletedAt) {
      return;
    }
    const notifier = this.alepha.inject(ChatMentionNotifier);
    // The message, its mentions, its reactions and the extracts its
    // mentions told commit together (#Q6421).
    await this.database.transactional(async () => {
      await notifier.forget(message.id);
      await this.messages.updateById(message.id, {
        body: "",
        references: [],
        attachments: [],
        // A bot's answer says as much in its cards and its steps. A turn still
        // going keeps its own state, which its end needs.
        ...(message.cards?.length ? { cards: [] } : {}),
        ...(message.agentRun?.status === "done" ||
        message.agentRun?.status === "failed"
          ? {
              agentRun: {
                ...message.agentRun,
                input: undefined,
                pending: undefined,
                asked: undefined,
                tools: undefined,
              },
            }
          : {}),
        deletedAt: this.dateTime.nowISOString(),
      });
      await this.mentions.deleteMany({ messageId: { eq: message.id } });
      await this.reactions.deleteMany({ messageId: { eq: message.id } });
    });
    // Again, for a mention recorded before the message said it is deleted.
    await notifier.forget(message.id);
    // Its files go with its words: nobody can open them any more.
    if (message.attachments?.length) {
      await this.files.deleteFiles(message.attachments, {
        bucket: ChatBuckets.ATTACHMENT_BUCKET,
      });
    }
    await this.live.send(await this.audience.of(room), {
      type: "message.deleted",
      projectId: room.projectId,
      roomId: room.id,
      messageId: message.id,
    });
  }

  /**
   * Move the member's read state forward to `messageId`, never back. A
   * member who never joined an open room has no state to move.
   */
  public async markRead(
    projectId: number,
    roomId: string,
    userId: string,
    messageId: string,
  ): Promise<void> {
    const room = await this.rooms.visibleRoom(projectId, roomId, userId);
    // Only a message of this room moves the read state (#Q4986): ids are
    // compared as time-ordered v7 strings, so a stray id (a pending
    // message's local v4, another room's) could sort past every later
    // message and leave the room read for good.
    await this.messageIn(room, messageId);
    const membership = ChatRoomService.isGeneral(room)
      ? await this.rooms.generalStateOf(room, userId)
      : await this.rooms.membershipOf(room.id, userId);
    if (!membership) {
      return;
    }
    if (
      membership.lastReadMessageId &&
      membership.lastReadMessageId >= messageId
    ) {
      return;
    }
    await this.roomMembers.updateById(membership.id, {
      lastReadMessageId: messageId,
    });
    // Its mentions in the inbox go with it (#Q4191).
    await this.alepha.inject(ChatMentionNotifier).markRead(room, userId);
  }

  public async setNotifyLevel(
    projectId: number,
    roomId: string,
    userId: string,
    level: "mentions" | "muted",
  ): Promise<void> {
    await this.rooms.join(projectId, roomId, userId);
    const membership = await this.rooms.membershipOf(roomId, userId);
    if (membership) {
      await this.roomMembers.updateById(membership.id, { notifyLevel: level });
    }
  }

  /**
   * Unread messages and unread mentions of the caller, for every room of
   * the project they are a member of, in ONE query: messages newer than
   * the member's read state, not their own, not deleted.
   *
   * Plan on SQLite (`EXPLAIN QUERY PLAN`, recorded in
   * #F1528): the member's rows by `chat_room_members_user_id_idx`, the room
   * by its key, each room's messages by `chat_messages_room_id_id_idx` as a
   * range (`room_id=? AND id>?`) past the read state, the mention by
   * `chat_mentions_message_id_idx`. No scan of a whole table: the cost is
   * the unread messages themselves.
   *
   * The read state falls back to the nil UUID rather than `IS NULL OR`: an
   * `OR` there turns the range into every message of the room.
   */
  public async unreadCounts(
    projectId: number,
    userId: string,
  ): Promise<
    Array<{
      roomId: string;
      unread: number;
      mentions: number;
      notifyLevel: "mentions" | "muted";
    }>
  > {
    const member = this.roomMembers.table;
    const message = this.messages.table;
    const mention = this.mentions.table;
    const room = this.roomRows.table;
    const rows = await this.database.run(
      sql`
        SELECT ${member.roomId} AS room_id,
          ${member.notifyLevel} AS notify_level,
          COUNT(${message.id}) AS unread,
          COUNT(CASE WHEN ${room.directKey} IS NOT NULL THEN ${message.id} ELSE ${mention.id} END) AS mentions
        FROM ${member}
        JOIN ${room} ON ${room.id} = ${member.roomId}
        JOIN ${message} ON ${message.roomId} = ${member.roomId}
          AND ${message.id} > COALESCE(${member.lastReadMessageId}, ${ChatMessageService.NIL})
        LEFT JOIN ${mention} ON ${mention.messageId} = ${message.id}
          AND ${mention.userId} = ${member.userId}
        WHERE ${member.userId} = ${userId}
          AND ${room.projectId} = ${projectId}
          AND ${room.personalOf} IS NULL
          AND ${room.hostJobId} IS NULL
          AND ${message.deletedAt} IS NULL
          AND (${message.authorId} IS NULL OR ${message.authorId} <> ${member.userId})
        GROUP BY ${member.roomId}, ${member.notifyLevel}
      `,
      z.object({
        room_id: z.text(),
        notify_level: z.text(),
        unread: z.any(),
        mentions: z.any(),
      }),
    );
    return rows.map((row) => ({
      roomId: String(row.room_id),
      unread: Number(row.unread),
      mentions: Number(row.mentions),
      notifyLevel: row.notify_level === "muted" ? "muted" : "mentions",
    }));
  }

  /**
   * Unread non-muted chat messages of the caller across several projects in
   * one grouped query (#Q5394), excluding personal assistant rooms and own
   * messages, for the project rail hover card.
   */
  public async unreadCountsByProjects(
    projectIds: readonly number[],
    userId: string,
  ): Promise<Map<number, number>> {
    const out = new Map<number, number>();
    if (projectIds.length === 0) return out;
    const member = this.roomMembers.table;
    const message = this.messages.table;
    const room = this.roomRows.table;
    const ids = sql.join(
      projectIds.map((id) => sql`${id}`),
      sql`, `,
    );
    const rows = await this.database.run(
      sql`
        SELECT ${room.projectId} AS project_id,
          COUNT(${message.id}) AS unread
        FROM ${member}
        JOIN ${room} ON ${room.id} = ${member.roomId}
        JOIN ${message} ON ${message.roomId} = ${member.roomId}
          AND ${message.id} > COALESCE(${member.lastReadMessageId}, ${ChatMessageService.NIL})
        WHERE ${member.userId} = ${userId}
          AND ${member.notifyLevel} <> 'muted'
          AND ${room.projectId} IN (${ids})
          AND ${room.personalOf} IS NULL
          AND ${room.hostJobId} IS NULL
          AND ${message.deletedAt} IS NULL
          AND (${message.authorId} IS NULL OR ${message.authorId} <> ${member.userId})
        GROUP BY ${room.projectId}
      `,
      z.object({
        project_id: z.coerce.number(),
        unread: z.coerce.number(),
      }),
    );
    for (const row of rows) {
      out.set(row.project_id, row.unread);
    }
    return out;
  }

  /**
   * Add or take back one emoji of the member under a message (#Q3939),
   * and send the message as it now reads to everyone in the room.
   */
  public async toggleReaction(
    projectId: number,
    roomId: string,
    messageId: string,
    userId: string,
    emoji: string,
  ): Promise<ChatMessageResource> {
    const room = await this.rooms.visibleRoom(projectId, roomId, userId);
    this.assertOpenForWrites(room);
    const message = await this.messageIn(room, messageId);
    if (message.deletedAt) {
      throw new ConflictError("A deleted message takes no reaction");
    }
    const mine = await this.reactions.findOne({
      where: {
        messageId: { eq: message.id },
        userId: { eq: userId },
        emoji: { eq: emoji },
      },
    });
    if (mine) {
      await this.reactions.deleteById(mine.id);
    } else {
      await this.reactions.create({
        messageId: message.id,
        roomId: room.id,
        userId,
        emoji,
      });
    }
    const [resource] = await this.decorate([message]);
    await this.live.send(await this.audience.of(room), {
      type: "message.updated",
      projectId,
      roomId: room.id,
      message: resource!,
    });
    return resource!;
  }

  /**
   * Messages as the API answers them: their mentions, files and reactions
   * read in one query each for the whole page, never one per message.
   */
  public async decorate(page: ChatMessage[]): Promise<ChatMessageResource[]> {
    if (page.length === 0) {
      return [];
    }
    const ids = page.map((it) => it.id);
    const originals = await this.originalsOf(page);
    const quoted = [...originals.values()].filter((it) => !it.deletedAt);
    const fileIds = [
      ...new Set([...page, ...quoted].flatMap((it) => it.attachments ?? [])),
    ];
    const agentIds = [
      ...new Set(
        [...page, ...quoted].flatMap((it) => (it.agentId ? [it.agentId] : [])),
      ),
    ];
    const [mentions, reactions, files, agents] = await Promise.all([
      this.mentions.findMany({ where: { messageId: { inArray: ids } } }),
      this.reactions.findMany({
        where: { messageId: { inArray: ids } },
        orderBy: [{ column: "createdAt", direction: "asc" }],
      }),
      fileIds.length
        ? this.files.fileRepository.findMany({
            where: { id: { inArray: fileIds } },
          })
        : Promise.resolve([]),
      agentIds.length
        ? this.agents.findMany(
            {
              where: { id: { inArray: agentIds } },
              columns: ["id", "name", "handle", "sprite"],
            },
            { force: true },
          )
        : Promise.resolve([]),
    ]);
    const fileById = new Map(files.map((file) => [file.id, file]));
    const agentById = new Map(agents.map((agent) => [agent.id, agent]));
    const filesOf = (message: Pick<ChatMessage, "attachments" | "cards">) => {
      // The pages of its mockups are its files too, drawn by its cards.
      const pages = new Set(CardFormat.designFiles(message.cards));
      return (message.attachments ?? []).flatMap((id) => {
        const file = pages.has(id) ? undefined : fileById.get(id);
        return file
          ? [
              {
                id,
                name: file.name,
                mimeType: file.mimeType,
                size: file.size,
                url: `/api/files/${id}`,
              },
            ]
          : [];
      });
    };
    const botOf = (message: Pick<ChatMessage, "agentId">) => {
      const agent = message.agentId
        ? agentById.get(message.agentId)
        : undefined;
      return agent
        ? { agentName: agent.name, agentSprite: BotSprites.ofRow(agent) }
        : {};
    };
    return page.map((message) => {
      const emoji = new Map<string, string[]>();
      for (const reaction of reactions) {
        if (reaction.messageId !== message.id) continue;
        emoji.set(reaction.emoji, [
          ...(emoji.get(reaction.emoji) ?? []),
          reaction.userId,
        ]);
      }
      const original = message.replyToId
        ? originals.get(message.replyToId)
        : undefined;
      return this.toResource(message, {
        ...botOf(message),
        ...(message.replyToId
          ? {
              replyTo: original
                ? ChatReplyQuote.of({
                    ...original,
                    ...botOf(original),
                    ...(original.cards?.length
                      ? { cardsText: CardText.all(original.cards) }
                      : {}),
                    attachments: filesOf(original),
                  })
                : ChatReplyQuote.deleted(message.replyToId),
            }
          : {}),
        mentions: mentions
          .filter((it) => it.messageId === message.id && it.userId)
          .map((it) => it.userId!),
        reactions: [...emoji].map(([key, userIds]) => ({
          emoji: key,
          userIds,
        })),
        attachments: filesOf(message),
      });
    });
  }

  /**
   * The messages a page's replies answer (#Q5991), by id: those the page
   * does not hold are read in one query, and none is when it has no reply.
   */
  protected async originalsOf(page: ChatMessage[]) {
    type Original = Pick<
      ChatMessage,
      | "id"
      | "authorId"
      | "agent"
      | "agentId"
      | "body"
      | "cards"
      | "attachments"
      | "deletedAt"
    >;
    const wanted = new Set(
      page.flatMap((it) =>
        it.replyToId && !it.deletedAt ? [it.replyToId] : [],
      ),
    );
    const originals = new Map<string, Original>(
      page.filter((it) => wanted.has(it.id)).map((it) => [it.id, it]),
    );
    const missing = [...wanted].filter((id) => !originals.has(id));
    if (missing.length > 0) {
      const rows = await this.messages.findMany({
        where: { id: { inArray: missing } },
        columns: [
          "id",
          "authorId",
          "agent",
          "agentId",
          "body",
          "cards",
          "attachments",
          "deletedAt",
        ],
      });
      for (const row of rows) originals.set(row.id, row);
    }
    return originals;
  }

  public toResource(
    message: ChatMessage,
    extras: Pick<
      ChatMessageResource,
      | "mentions"
      | "reactions"
      | "attachments"
      | "agentName"
      | "agentSprite"
      | "replyTo"
    >,
  ): ChatMessageResource {
    return {
      id: message.id,
      roomId: message.roomId,
      createdAt: message.createdAt,
      ...(message.authorId ? { authorId: message.authorId } : {}),
      ...(message.agent ? { agent: message.agent } : {}),
      ...(message.agentId ? { agentId: message.agentId } : {}),
      ...(extras.agentName ? { agentName: extras.agentName } : {}),
      ...(extras.agentSprite ? { agentSprite: extras.agentSprite } : {}),
      body: message.body,
      ...(message.idempotencyKey
        ? { idempotencyKey: message.idempotencyKey }
        : {}),
      references: message.references ?? [],
      ...(message.wake ? { wake: message.wake } : {}),
      ...(extras.replyTo && !message.deletedAt
        ? { replyTo: extras.replyTo }
        : {}),
      ...(message.editedAt ? { editedAt: message.editedAt } : {}),
      ...(message.deletedAt ? { deletedAt: message.deletedAt } : {}),
      ...(message.agentRun
        ? {
            agentRun: {
              status: message.agentRun.status,
              mentionerId: message.agentRun.mentionerId,
              ...(message.agentRun.jobId
                ? { jobId: message.agentRun.jobId }
                : {}),
              ...(message.agentRun.tool ? { tool: message.agentRun.tool } : {}),
              ...(message.agentRun.input
                ? { input: message.agentRun.input }
                : {}),
              ...(message.agentRun.startedAt
                ? { startedAt: message.agentRun.startedAt }
                : {}),
              ...(message.agentRun.finishedAt
                ? { finishedAt: message.agentRun.finishedAt }
                : {}),
              ...(message.agentRun.tools
                ? { tools: message.agentRun.tools }
                : {}),
              ...(message.agentRun.waits
                ? { waits: message.agentRun.waits }
                : {}),
              ...(message.agentRun.pending
                ? { pending: message.agentRun.pending }
                : {}),
              ...(message.agentRun.asked?.length
                ? { asked: message.agentRun.asked }
                : {}),
            },
          }
        : {}),
      ...(message.cards?.length && !message.deletedAt
        ? { cards: message.cards, cardsText: CardText.all(message.cards) }
        : {}),
      mentions: message.deletedAt ? [] : extras.mentions,
      reactions: message.deletedAt ? [] : extras.reactions,
      attachments: message.deletedAt ? [] : extras.attachments,
    };
  }

  protected async parse(room: ChatRoom, body: string) {
    const [audience, roster] = await Promise.all([
      this.audience.of(room),
      this.roster.of(room.projectId),
    ]);
    const allowed = new Set(audience);
    return this.parser.parse(
      body,
      roster.filter((it) => allowed.has(it.userId)),
      [],
    );
  }

  protected async writeMentions(
    message: ChatMessage,
    userIds: string[],
  ): Promise<void> {
    for (const mentioned of userIds) {
      await this.mentions.create({
        messageId: message.id,
        roomId: message.roomId,
        userId: mentioned,
      });
    }
  }

  protected async messageIn(
    room: ChatRoom,
    messageId: string,
  ): Promise<ChatMessage> {
    const message = await this.messages.findOne({
      where: { id: { eq: messageId } },
    });
    if (!message || message.roomId !== room.id) {
      throw new NotFoundError("Message not found");
    }
    return message;
  }

  /**
   * Asserts that `userId` may upload an attachment in `projectId`: `chat`
   * capability + `chat:write` (a room), `ai:chat` (a message to a bot,
   * whether or not Chat is on, #Q5697), or `prompts` capability +
   * `machine:read` (for `Job` session file drops, #E236).
   */
  public async assertCanUpload(
    projectId: number,
    user: UserAccountToken,
  ): Promise<void> {
    const userId = user.id;
    const caps = await this.security.capabilitiesOf(projectId);
    const chatOn = this.security.hasCapability(caps, "chat");
    const promptsOn = this.security.hasCapability(caps, "prompts");
    if (
      chatOn &&
      (await this.security.holds(projectId, userId, "chat:write"))
    ) {
      return;
    }
    // `ai:chat` is application scope (a realm role's, never a rank's), so
    // it is read off the token; a member still needs `project:read`.
    if (
      this.auth.checkUserPermission(user, LorePermissions.AI_CHAT)
        .isAuthorized &&
      (await this.security.holds(projectId, userId, "project:read"))
    ) {
      return;
    }
    if (
      promptsOn &&
      (await this.security.holds(projectId, userId, "machine:read"))
    ) {
      return;
    }
    throw new ForbiddenError(
      chatOn
        ? "Uploading chat attachments requires chat:write"
        : "Uploading attachments requires ai:chat or machine:read",
    );
  }

  /**
   * A chat file as the reader may open it (#Q5160, #E236): the message listing
   * it must be in a room of the project the reader sees, or it does not exist
   * for them (404, as `ChatFileAccess` answers). For a `Job` session room,
   * allows members with `machine:read` or a running `ak_lorejob_*` key scoped
   * to that room's job even when `chat` capability is off.
   */
  public async attachment(
    projectId: number,
    fileId: string,
    userOrId: UserAccountToken | string,
  ): Promise<{
    id: string;
    name: string;
    mimeType: string;
    size: number;
    data: string;
  }> {
    const user = typeof userOrId === "string" ? undefined : userOrId;
    const userId = typeof userOrId === "string" ? userOrId : userOrId.id;
    const message = await this.messages.findOne({
      where: { attachments: { like: `%"${fileId}"%` } },
    });
    if (!message || !(message.attachments ?? []).includes(fileId)) {
      throw new NotFoundError("File not found");
    }
    const rawRoom = await this.rooms.roomById(message.roomId);
    if (!rawRoom || rawRoom.projectId !== projectId) {
      throw new NotFoundError("File not found");
    }
    if (ChatRoomService.isJobRoom(rawRoom)) {
      await this.security.assertCapability(projectId, "prompts");
      const jobKey =
        (user ? await this.jobKeys.scopeOf(user) : undefined) ??
        (await this.jobKeys.current());
      if (jobKey) {
        let sameSession =
          jobKey.projectId === projectId && rawRoom.hostJobId === jobKey.jobId;
        if (!sameSession && jobKey.projectId === projectId) {
          const jobMessages = await this.messages.findMany({
            where: {
              roomId: { eq: rawRoom.id },
              agent: { eq: rawRoom.agent ?? "job" },
            },
          });
          sameSession = jobMessages.some(
            (msg) => msg.agentRun?.jobId === jobKey.jobId,
          );
        }
        if (!sameSession) {
          throw new NotFoundError("File not found");
        }
      } else if (
        !(await this.security.holds(projectId, userId, "machine:read"))
      ) {
        throw new ForbiddenError(
          "Reading Job session attachments requires the machine:read permission",
        );
      }
    } else if (rawRoom.personalOf) {
      // A personal bot room's files are its member's (#Q5697): no Chat.
      if (!(await this.security.holds(projectId, userId, "project:read"))) {
        throw new ForbiddenError(
          "Reading bot conversation attachments requires the project:read permission",
        );
      }
      await this.rooms.visibleRoom(projectId, message.roomId, userId);
    } else {
      await this.security.assertCapability(projectId, "chat");
      if (!(await this.security.holds(projectId, userId, "chat:read"))) {
        throw new ForbiddenError(
          "Reading chat attachments requires the chat:read permission",
        );
      }
      // Throws 404 for a room of another project, or a private room the
      // reader is not in.
      await this.rooms.visibleRoom(projectId, message.roomId, userId);
    }
    const bucket = this.alepha.inject(ChatBuckets).attachments;
    // Scoped to the chat bucket; a row can outlive its blob.
    const file = await bucket.get(fileId).catch(() => undefined);
    if (!file) {
      throw new NotFoundError("File not found");
    }
    const blob = await bucket.download(file);
    return {
      id: file.id,
      name: file.name,
      mimeType: file.mimeType,
      size: file.size,
      data: Buffer.from(await blob.arrayBuffer()).toString("base64"),
    };
  }

  /**
   * A message carries only files its author uploaded to chat: never somebody
   * else's, nor one from another bucket, whose reader rule would differ.
   * Public for the assistant's personal rooms (#Q5160).
   */
  public async assertOwnUploads(
    fileIds: string[],
    userId: string,
  ): Promise<
    Array<{ id: string; name: string; mimeType: string; size: number }>
  > {
    if (fileIds.length === 0) return [];
    const owned = await this.files.fileRepository.findMany({
      where: {
        id: { inArray: fileIds },
        creator: { eq: userId },
        bucket: { eq: ChatBuckets.ATTACHMENT_BUCKET },
      },
      columns: ["id", "name", "mimeType", "size"],
    });
    if (owned.length !== new Set(fileIds).size) {
      throw new BadRequestError(
        "A message can only carry files you uploaded to chat",
      );
    }
    const byId = new Map(owned.map((file) => [file.id, file]));
    return fileIds.flatMap((id) => {
      const file = byId.get(id);
      return file ? [file] : [];
    });
  }

  protected assertOpenForWrites(room: ChatRoom): void {
    if (room.archivedAt) {
      throw new ConflictError(
        "This room is archived: it stays readable and takes no new message",
      );
    }
  }
}
