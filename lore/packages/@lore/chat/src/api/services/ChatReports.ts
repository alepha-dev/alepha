import { type ReportedContent, ReportSubjects } from "@lore/core/api";
import { CardText } from "@lore/core/schemas";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "alepha/server";

import { bots } from "../entities/bots.ts";
import { type ChatMessage, chatMessages } from "../entities/chatMessages.ts";
import type { ChatRoom } from "../entities/chatRooms.ts";
import { ChatMessageService } from "./ChatMessageService.ts";
import { ChatRoomService } from "./ChatRoomService.ts";

/**
 * Chat's messages as something to report (#Q6165): a room's, a direct
 * message's, and the answers of a bot, in a room or in its own conversation.
 *
 * Who may report one is who may read it. A room the reader is not in does not
 * exist for them, so every refusal is the same 404.
 */
export class ChatReports {
  protected readonly messages = $repository(chatMessages);
  protected readonly bots = $repository(bots);
  protected readonly service = $inject(ChatMessageService);
  protected readonly rooms = $inject(ChatRoomService);

  constructor() {
    $inject(ReportSubjects).register({
      kind: "chat-message",
      load: (id, reader) => this.load(id, reader),
      remove: (id) => this.remove(id),
    });
  }

  protected async load(
    id: string,
    reader: UserAccountToken,
  ): Promise<ReportedContent> {
    const message = await this.find(id);
    // A deleted message has nothing left to copy. One with neither author nor
    // bot is a deleted account's: its words are still there to report.
    if (!message || message.deletedAt || message.wake) {
      throw new NotFoundError("Message not found");
    }
    const row = await this.rooms.roomById(message.roomId);
    if (!row) {
      throw new NotFoundError("Message not found");
    }
    const room = await this.readable(row, reader);
    // The copy would hold half of it, and its end would write it back after a
    // removal.
    if (
      message.agentRun?.status === "running" ||
      message.agentRun?.status === "paused"
    ) {
      throw new ConflictError(
        "This answer is still being written. Report it once it is finished.",
      );
    }
    const bot = message.agent ? await this.botName(message) : undefined;
    return {
      projectId: room.projectId,
      place: this.placeOf(room),
      ...(message.authorId ? { authorId: message.authorId } : {}),
      ...(bot ? { bot } : {}),
      body: [
        message.body,
        ...(message.cards?.length ? [CardText.all(message.cards)] : []),
      ]
        .filter((it) => it.trim())
        .join("\n\n"),
      fileIds: message.attachments ?? [],
    };
  }

  protected async remove(id: string): Promise<void> {
    const message = await this.find(id);
    const room = message && (await this.rooms.roomById(message.roomId));
    if (message && room) {
      await this.service.erase(room, message);
    }
  }

  protected async readable(
    room: ChatRoom,
    reader: UserAccountToken,
  ): Promise<ChatRoom> {
    try {
      return await this.service.readableRoom(
        room.projectId,
        room.id,
        reader.id,
      );
    } catch (error) {
      if (
        error instanceof NotFoundError ||
        error instanceof ForbiddenError ||
        error instanceof BadRequestError
      ) {
        throw new NotFoundError("Message not found");
      }
      throw error;
    }
  }

  /**
   * An open room is named; a private one is only called that, to an admin who
   * is not in it.
   */
  protected placeOf(room: ChatRoom): string {
    if (ChatRoomService.isJobRoom(room)) return "Job session";
    if (room.personalOf) return "Conversation with a bot";
    if (room.directKey) return "Direct message";
    return room.private ? "Private room" : `#${room.name}`;
  }

  protected async botName(message: ChatMessage): Promise<string> {
    const bot = message.agentId
      ? await this.bots.findById(message.agentId, { force: true })
      : undefined;
    return bot?.name ?? message.agent ?? "Bot";
  }

  protected async find(id: string): Promise<ChatMessage | undefined> {
    return /^[0-9a-f-]{36}$/i.test(id)
      ? await this.messages.findById(id)
      : undefined;
  }
}
