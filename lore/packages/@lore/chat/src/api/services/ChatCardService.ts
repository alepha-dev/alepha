import { $inject, Alepha } from "alepha";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import { BadRequestError } from "alepha/server";

import { CardFormat } from "../../schemas/cards/CardFormat.ts";
import type { Card } from "../../schemas/cards/cardSchema.ts";
import { type ChatMessage, chatMessages } from "../entities/chatMessages.ts";
import { chatRooms } from "../entities/chatRooms.ts";
import { chatSessions } from "../entities/chatSessions.ts";
import { ChatAudience } from "./ChatAudience.ts";
import { ChatLive } from "./ChatLive.ts";
import { ChatMessageService } from "./ChatMessageService.ts";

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

  /**
   * Append `card` to the running answer of the chat session `sessionId`
   * (a job key's `chatSessionId`), and publish `message.updated`. Refused,
   * with the rule broken, when no answer is running or the card breaks a
   * bound of {@link CardFormat}.
   */
  public async show(
    sessionId: string,
    card: Card,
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
      (answer.agentRun?.status !== "running" &&
        answer.agentRun?.status !== "paused")
    ) {
      throw new BadRequestError(
        "No answer of yours is running in this chat: a card goes under the answer of the turn that shows it.",
      );
    }
    const existing = answer.cards ?? [];
    const refusal = CardFormat.refusalOf(card, existing);
    if (refusal) {
      throw new BadRequestError(refusal);
    }
    // Re-read just before the write, so an answer recorded or a card shown
    // meanwhile is kept, and the bounds hold against what is stored.
    const fresh =
      (
        await this.messages.findOne({ where: { id: { eq: answer.id } } })
      )?.cards ?? existing;
    const late = CardFormat.refusalOf(card, fresh);
    if (late) {
      throw new BadRequestError(late);
    }
    const stored = await this.messages.updateById(answer.id, {
      cards: [...fresh, CardFormat.toStored(card)],
    });
    await this.publish(stored);
    return {
      index: fresh.length,
      input: CardFormat.hasInput(card),
      answer: stored,
    };
  }

  /**
   * Send `message.updated` for `message` to its room's audience, read now.
   */
  public async publish(message: ChatMessage): Promise<void> {
    const room = await this.rooms.findOne({
      where: { id: { eq: message.roomId } },
    });
    if (!room) return;
    const [resource] = await this.alepha
      .inject(ChatMessageService)
      .decorate([message]);
    await this.live.send(await this.audience.of(room), {
      type: "message.updated",
      projectId: room.projectId,
      roomId: room.id,
      message: resource!,
    });
  }
}
