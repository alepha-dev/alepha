import { ProjectDashboardBoardService } from "@lore/core/api";
import {
  CardFormat,
  cardSchema,
  type DashboardCardResource,
} from "@lore/core/schemas";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError, NotFoundError } from "alepha/server";

import { chatMessages } from "../entities/chatMessages.ts";
import { ChatMessageService } from "./ChatMessageService.ts";

/**
 * Pins a card a bot showed to a project dashboard (#Q5930): the tile holds a
 * copy of the stored card, dated from when the bot showed it, and outlives
 * the message, the room and the bot.
 *
 * ⚠️ The caller names a message and a place in it, never the card: that is
 * what lets the tile's sources read as verified. The card is read from
 * storage here, as a room's reader would see it.
 */
export class ChatCardPinService {
  protected readonly messages = $repository(chatMessages);
  protected readonly reader = $inject(ChatMessageService);
  protected readonly board = $inject(ProjectDashboardBoardService);

  public async pin(
    projectId: number,
    roomId: string,
    messageId: string,
    index: number,
    user: UserAccountToken,
    dashboardId?: number,
  ): Promise<DashboardCardResource> {
    const room = await this.reader.readableRoom(projectId, roomId, user.id);
    const message = await this.messages.findOne({
      where: { id: { eq: messageId } },
    });
    if (!message || message.roomId !== room.id || message.deletedAt) {
      throw new NotFoundError("Message not found");
    }
    const stored = message.cards?.[index];
    if (!stored) {
      throw new NotFoundError("Card not found");
    }
    if (CardFormat.hasInput(stored)) {
      throw new BadRequestError(
        "This card asks for an answer, and a dashboard takes none: only a card of display blocks can be pinned",
      );
    }
    // A mockup's page is a file of its message (#Q5989), gone with it, and a
    // tile outlives both.
    if (stored.blocks.some((block) => block.type === "design")) {
      throw new BadRequestError(
        "This card holds a mockup, which stays with its message: a card with a mockup cannot be pinned",
      );
    }
    // Stored loosely, so a card of another version may be here.
    const card = cardSchema.safeParse(stored);
    if (!card.success) {
      throw new BadRequestError(
        "This card holds a block this version of Lore cannot show, so it cannot be pinned",
      );
    }
    return this.board.add(
      projectId,
      dashboardId,
      {
        metric: "card",
        scope: { kind: "projects", projectIds: [projectId] },
        filters: { card: card.data },
      },
      user,
      {
        messageId: message.id,
        cardIndex: index,
        shownAt: message.createdAt,
      },
    );
  }
}
