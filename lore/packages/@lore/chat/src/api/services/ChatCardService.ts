import {
  ProjectRoster,
  type ProjectRosterEntry,
  ProjectSecurityService,
} from "@lore/core/api";
import {
  type CardAnswerInput,
  type CardBlock,
  CardFormat,
  type SentCard,
  type StoredCard,
} from "@lore/core/schemas";
import { $inject, Alepha } from "alepha";
import { FileService } from "alepha/api/files";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository, DbConflictError } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "alepha/server";
import { FileSystemProvider } from "alepha/system";

import { type Bot, bots } from "../entities/bots.ts";
import { chatCardAnswers } from "../entities/chatCardAnswers.ts";
import { type ChatMessage, chatMessages } from "../entities/chatMessages.ts";
import { type ChatRoom, chatRooms } from "../entities/chatRooms.ts";
import { chatSessions } from "../entities/chatSessions.ts";
import type { ChatMessageResource } from "../schemas/chatMessageResourceSchema.ts";
import { ChatAudience } from "./ChatAudience.ts";
import { ChatBuckets } from "./ChatBuckets.ts";
import { ChatLive } from "./ChatLive.ts";
import { ChatMessageService } from "./ChatMessageService.ts";
import { ChatPersonalRoomService } from "./ChatPersonalRoomService.ts";
import { ChatRoomService } from "./ChatRoomService.ts";
import { ChatTurnCalls } from "./ChatTurnCalls.ts";

/**
 * The cards of bot answers (#E249): `card_show` appends one to the answer
 * its chat session is running, and every reader of the room hears of it.
 *
 * The answer is the session's `activeAnswerId`, never a message the bot
 * names: a card goes under the turn that showed it, and nowhere else.
 */
export class ChatCardService {
  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();
  protected readonly sessions = $repository(chatSessions);
  protected readonly messages = $repository(chatMessages);
  protected readonly rooms = $repository(chatRooms);
  protected readonly audience = $inject(ChatAudience);
  protected readonly live = $inject(ChatLive);
  protected readonly answers = $repository(chatCardAnswers);
  protected readonly bots = $repository(bots);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly roster = $inject(ProjectRoster);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly files = $inject(FileService);
  protected readonly fs = $inject(FileSystemProvider);

  /**
   * How many of a bot's latest answers a typed reply looks through for an
   * open input card.
   */
  protected static readonly OPEN_CARD_LOOKBACK = 20;

  protected static readonly NO_ANSWER =
    "No answer of yours is running in this chat: a card goes under the answer of the turn that shows it.";

  /**
   * The file a `design` block names while its card is only checked.
   */
  protected static readonly NO_FILE = "00000000-0000-0000-0000-000000000000";

  /**
   * The longest message a member may send (`chatMessageBodySchema`): an
   * answer posted longer would be a message no member could type.
   */
  protected static readonly BODY_MAX = 4000;

  /**
   * Append `card` to the running answer of the chat session `sessionId`
   * (a job key's `chatSessionId`), and publish `message.updated`. Refused,
   * with the rule broken, when no answer is running or the card breaks a
   * bound of {@link CardFormat}. The page of a `design` block (#Q5989)
   * becomes a file of the answer, and the card keeps its reference.
   */
  public async show(
    sessionId: string,
    card: SentCard,
  ): Promise<{ index: number; input: boolean; answer: ChatMessage }> {
    const session = await this.sessions.findOne({
      where: { sessionId: { eq: sessionId } },
    });
    const answer = session?.activeAnswerId
      ? await this.messages.findOne({
          where: { id: { eq: session.activeAnswerId } },
        })
      : undefined;
    if (
      !answer ||
      answer.deletedAt ||
      (answer.agentRun?.status !== "running" &&
        answer.agentRun?.status !== "paused")
    ) {
      throw new BadRequestError(ChatCardService.NO_ANSWER);
    }
    const existing = answer.cards ?? [];
    // Checked before any page is stored, so with ids that name no file.
    const draft = CardFormat.withFiles(
      card,
      card.blocks.map(() => ChatCardService.NO_FILE),
    );
    const refusal =
      CardFormat.questionRefusal(card) ??
      CardFormat.designRefusal(card) ??
      CardFormat.refusalOf(draft, existing);
    if (refusal) {
      throw new BadRequestError(refusal);
    }
    // A verified source names a Lore tool this turn called (#Q5875).
    const called = await this.alepha.inject(ChatTurnCalls).of(answer.id);
    for (const [index, block] of card.blocks.entries()) {
      if (
        (block.type === "stat" ||
          block.type === "table" ||
          block.type === "chart") &&
        "tool" in block.source &&
        !called.has(block.source.tool)
      ) {
        throw new BadRequestError(
          `blocks[${index}].source: you did not call ${block.source.tool} in this turn. Name a Lore tool you called for these figures, or { unverified: "<where they come from>" }.`,
        );
      }
    }
    const pages = await this.storePages(card);
    try {
      // Re-read just before the write, so an answer recorded or a card shown
      // meanwhile is kept, and the bounds hold against what is stored.
      const fresh = await this.messages.findOne({
        where: { id: { eq: answer.id } },
      });
      // Deleted meanwhile, with its files: a page added now would stay.
      if (fresh?.deletedAt) {
        throw new BadRequestError(ChatCardService.NO_ANSWER);
      }
      const cards = fresh?.cards ?? existing;
      const late = CardFormat.refusalOf(draft, cards);
      if (late) {
        throw new BadRequestError(late);
      }
      const stored = await this.messages.updateById(answer.id, {
        cards: [
          ...cards,
          CardFormat.toStored(
            this.withoutMentions(
              CardFormat.withFiles(card, pages),
              await this.handleOf(answer),
            ),
          ),
        ],
        // The answer's own files: whoever reads it reads them, and they go
        // when it goes (`ChatFileAccess`, `ChatMessageService.remove`).
        ...(pages.length
          ? { attachments: [...(fresh?.attachments ?? []), ...pages] }
          : {}),
      });
      await this.publish(stored);
      return {
        index: cards.length,
        input: CardFormat.hasInput(card),
        answer: stored,
      };
    } catch (error) {
      await this.dropPages(answer.id, pages);
      throw error;
    }
  }

  /**
   * Stores the page of each `design` block of `card` (#Q5989) and answers
   * the files' ids, in the order of the blocks. They have no creator, so no
   * member can attach one to a message of their own.
   */
  protected async storePages(card: SentCard): Promise<string[]> {
    const ids: string[] = [];
    try {
      for (const block of card.blocks) {
        if (block.type !== "design") continue;
        const file = await this.files.uploadFile(
          this.fs.createFile({
            text: block.html,
            name: "mockup.html",
            type: "text/html",
          }),
          { bucket: ChatBuckets.ATTACHMENT_BUCKET },
        );
        ids.push(file.id);
      }
    } catch (error) {
      await this.files.deleteFiles(ids, {
        bucket: ChatBuckets.ATTACHMENT_BUCKET,
      });
      throw error;
    }
    return ids;
  }

  /**
   * Deletes the pages of a card that was not kept: none when the answer
   * lists them, as when only the publication failed.
   */
  protected async dropPages(messageId: string, pages: string[]): Promise<void> {
    if (pages.length === 0) return;
    const message = await this.messages.findOne({
      where: { id: { eq: messageId } },
    });
    const kept = new Set(message?.attachments ?? []);
    await this.files.deleteFiles(
      pages.filter((id) => !kept.has(id)),
      { bucket: ChatBuckets.ATTACHMENT_BUCKET },
    );
  }

  /**
   * The mentioner answers the input card `index` of the answer `messageId`
   * (#E249): checked against the block, recorded once (a second answer,
   * from another click or tab, is a 409), then posted to the bot as the
   * member's own next message, which starts its next turn on the same
   * session under the member's rights.
   */
  public async answer(
    projectId: number,
    roomId: string,
    messageId: string,
    index: number,
    user: UserAccountToken,
    input: CardAnswerInput,
  ): Promise<ChatMessageResource> {
    const rooms = this.alepha.inject(ChatRoomService);
    const room = await rooms.visibleRoom(projectId, roomId, user.id);
    const message = await this.messages.findOne({
      where: { id: { eq: messageId } },
    });
    if (!message || message.roomId !== room.id || !message.agent) {
      throw new NotFoundError("Message not found");
    }
    if (message.agentRun?.mentionerId !== user.id) {
      throw new ForbiddenError(
        "Only the member who asked the bot answers its card",
      );
    }
    if (message.deletedAt) {
      throw new NotFoundError("Message not found");
    }
    // The bot takes the answer as its next turn, which cannot start while
    // this one runs: answered now, it would never reach the bot.
    if (
      message.agentRun.status === "running" ||
      message.agentRun.status === "paused"
    ) {
      throw new ConflictError(
        "The bot is still answering: answer its card once its answer is done",
      );
    }
    // A room's answer is a message in it: `chat:write`, as a send. A
    // personal conversation's send checks its own rights.
    if (
      !room.personalOf &&
      !(await this.security.holds(projectId, user.id, "chat:write"))
    ) {
      throw new ForbiddenError("Answering a card in a room needs chat:write");
    }
    const stored = message.cards?.[index];
    const asked = stored
      ? CardFormat.inputOf(CardFormat.narrow(stored))
      : undefined;
    if (!stored || !asked) {
      throw new NotFoundError("This card asks nothing");
    }
    if (stored.answer) {
      throw new ConflictError("This card was answered already");
    }
    const checked = CardFormat.checkAnswer(asked.block, input);
    if (typeof checked === "string") {
      throw new BadRequestError(checked);
    }
    // The member's message, as if they had typed it: in a room it names
    // the bot by its handle now (a renamed bot keeps its answers), in a
    // personal conversation every message is to it.
    let body = checked.posted;
    let projectBots: Bot[] | undefined;
    if (!room.personalOf) {
      projectBots = await this.bots.findMany({
        where: { projectId: { eq: room.projectId }, builtin: { eq: false } },
      });
      const handle = message.agentId
        ? projectBots.find((it) => it.id === message.agentId)?.handle
        : message.agent;
      if (!handle) {
        throw new NotFoundError("This bot no longer exists");
      }
      // One mention, when the text names the bot already (#Q5908).
      body = this.mentions(checked.posted, handle)
        ? checked.posted
        : `@${handle} ${checked.posted}`;
    }
    if (body.length > ChatCardService.BODY_MAX) {
      throw new BadRequestError(
        `The answer is longer than a message may be (${ChatCardService.BODY_MAX} characters)`,
      );
    }
    // Read once for the whole answer (#Q5995): its own frame, and the send
    // below, one request.
    const [audience, roster] = await Promise.all([
      this.audience.of(room),
      this.roster.of(room.projectId),
    ]);
    const shared: ChatCardAnswerReads = {
      room,
      audience,
      roster,
      bots: projectBots,
    };
    const answered = await this.record(
      shared,
      message,
      index,
      user,
      checked.value,
    );
    if (!answered) {
      throw new ConflictError("This card was answered already");
    }
    try {
      if (room.personalOf) {
        await this.alepha
          .inject(ChatPersonalRoomService)
          .send(projectId, user, { roomId: room.id, body }, shared);
      } else {
        await this.alepha
          .inject(ChatMessageService)
          .send(
            projectId,
            room.id,
            user.id,
            body,
            [],
            user,
            undefined,
            undefined,
            shared,
          );
      }
    } catch (error) {
      // Not posted (a rate limit, an archived room): the card stays open,
      // so the member can answer it again.
      await this.unrecord(message.id, index);
      throw error;
    }
    return answered;
  }

  /**
   * The handle of the bot that wrote `message`, as it is now, or undefined
   * when the bot is gone.
   */
  protected async handleOf(message: ChatMessage): Promise<string | undefined> {
    if (!message.agentId) return message.agent;
    const bot = await this.bots.findOne({
      where: { id: { eq: message.agentId }, builtin: { eq: false } },
    });
    return bot?.handle;
  }

  /**
   * Whether `text` starts with the mention of `handle`, in any case.
   */
  protected mentions(text: string, handle: string): boolean {
    // The handle as `ChatMentionParser` reads one.
    const named = /^\s*@([\w.-]*\w)/.exec(text);
    return named?.[1]!.toLowerCase() === handle.toLowerCase();
  }

  /**
   * `text` without the mention of `handle` it starts with. A mention that is
   * part of the sentence ("@lore's queue") or all there is stays.
   */
  protected withoutMention(text: string, handle: string): string {
    if (!this.mentions(text, handle)) return text;
    return /^\s*@[\w.-]*\w[\s,:]+([^\s,:].*)$/s.exec(text)?.[1] ?? text;
  }

  /**
   * `card` with the bot's own mention taken off its buttons' `posts`
   * (#Q5908): the member's message names the bot anyway, and the card's
   * note reads what the button says.
   */
  protected withoutMentions<T extends { blocks: CardBlock[] }>(
    card: T,
    handle: string | undefined,
  ): T {
    if (!handle) return card;
    return {
      ...card,
      blocks: card.blocks.map((block) =>
        block.type === "actions"
          ? {
              ...block,
              buttons: block.buttons.map((button) => ({
                ...button,
                posts: this.withoutMention(button.posts, handle),
              })),
            }
          : block,
      ),
    };
  }

  /**
   * A member's message to `agent` in `room` (any bot of a personal room,
   * whose answers are all its one bot's) answers that bot's open input
   * card, when one of its latest answers to them holds one (#E249): as the
   * button or option it names, else as their words. How the CLI answers a
   * card. Nothing happens when there is no open card. `known` is what the
   * send that carries the reply read already.
   */
  public async closeByTypedReply(
    room: ChatRoom,
    user: UserAccountToken,
    agent: string | undefined,
    text: string,
    known: Pick<ChatCardAnswerReads, "audience" | "roster"> = {},
  ): Promise<void> {
    const recent = await this.messages.findMany({
      where: {
        roomId: { eq: room.id },
        ...(agent ? { agent: { eq: agent } } : { agent: { isNotNull: true } }),
      },
      orderBy: [{ column: "id", direction: "desc" }],
      limit: ChatCardService.OPEN_CARD_LOOKBACK,
    });
    // Only the bot's latest answer to the member: an older card left open
    // is not what they are replying to, and a running answer takes no
    // reply (its turn refuses the message).
    const message = recent.find((it) => it.agentRun?.mentionerId === user.id);
    if (
      !message ||
      message.deletedAt ||
      message.agentRun?.status === "running" ||
      message.agentRun?.status === "paused"
    ) {
      return;
    }
    {
      const index = (message.cards ?? []).findIndex(
        (card) => !card.answer && CardFormat.hasInput(card),
      );
      if (index < 0) return;
      const input = CardFormat.inputOf(
        CardFormat.narrow(message.cards![index]!),
      );
      if (!input) return;
      await this.record(
        { room, ...known },
        message,
        index,
        user,
        CardFormat.typedAnswer(input.block, text),
      );
      return;
    }
  }

  /**
   * Takes back an answer whose message could not be posted: the guard row
   * and the card's `answer` go, and the card is open again.
   */
  protected async unrecord(messageId: string, index: number): Promise<void> {
    await this.answers.deleteMany({
      messageId: { eq: messageId },
      cardIndex: { eq: index },
    });
    const fresh = await this.messages.findOne({
      where: { id: { eq: messageId } },
    });
    if (!fresh?.cards?.[index]) return;
    const cards = fresh.cards.map((card, at) => {
      if (at !== index) return card;
      const { answer: _answer, ...open } = card;
      return open;
    });
    await this.publish(await this.messages.updateById(messageId, { cards }));
  }

  /**
   * Writes `value` as card `index`'s answer once: the guard row's unique
   * insert decides, and the loser gets `undefined`. The winner gets the
   * message as its room was told of it.
   */
  protected async record(
    { room, audience, roster }: ChatCardAnswerReads,
    message: ChatMessage,
    index: number,
    user: UserAccountToken,
    value: Record<string, unknown>,
  ): Promise<ChatMessageResource | undefined> {
    try {
      await this.answers.create({
        messageId: message.id,
        roomId: message.roomId,
        cardIndex: index,
        userId: user.id,
      });
    } catch (error) {
      if (error instanceof DbConflictError) return undefined;
      throw error;
    }
    const byName = (roster ?? (await this.roster.of(room.projectId))).find(
      (it) => it.userId === user.id,
    )?.label;
    // Re-read: a card shown meanwhile must not be lost.
    const fresh =
      (await this.messages.findOne({ where: { id: { eq: message.id } } })) ??
      message;
    const cards: StoredCard[] = (fresh.cards ?? []).map((card, at) =>
      at === index
        ? {
            ...card,
            answer: {
              at: this.dateTime.nowISOString(),
              by: user.id,
              ...(byName ? { byName } : {}),
              value,
            },
          }
        : card,
    );
    const stored = await this.messages.updateById(message.id, { cards });
    return this.announce(room, stored, audience);
  }

  /**
   * Send `message.updated` for `message` to its room's audience, read now.
   */
  public async publish(message: ChatMessage): Promise<void> {
    const room = await this.rooms.findOne({
      where: { id: { eq: message.roomId } },
    });
    if (room) await this.announce(room, message);
  }

  /**
   * {@link publish} in a room already read, to `audience` when this request
   * read it already. Answers the message as it was sent.
   */
  protected async announce(
    room: ChatRoom,
    message: ChatMessage,
    audience?: string[],
  ): Promise<ChatMessageResource> {
    const [resource] = await this.alepha
      .inject(ChatMessageService)
      .decorate([message]);
    await this.live.send(audience ?? (await this.audience.of(room)), {
      type: "message.updated",
      projectId: room.projectId,
      roomId: room.id,
      message: resource!,
    });
    return resource!;
  }
}

/**
 * What answering a card and posting that answer both need (#Q5995), read once
 * and passed along within one request. Never kept beyond it: a member just
 * removed must not receive the next frame (`ChatAudience`).
 */
export interface ChatCardAnswerReads {
  /**
   * The room, which the reader was checked to see.
   */
  room: ChatRoom;
  audience?: string[];
  roster?: ProjectRosterEntry[];
  /**
   * The project's own bots, its built-ins' override rows left out.
   */
  bots?: Bot[];
}
