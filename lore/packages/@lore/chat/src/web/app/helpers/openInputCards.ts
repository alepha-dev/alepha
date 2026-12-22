import { CardFormat } from "@lore/core/schemas";
import type { ComposerTrayCard } from "@lore/core/web";

import type { ChatMessageResource } from "../../../schemas/index.ts";

/**
 * Every input card a bot asked the reader and nobody answered yet, oldest
 * first (#E249): what the tray above the composer asks. Only the member who
 * asked the bot gets them; the bot's message keeps a line of what was asked.
 * `messages` is oldest first.
 */
export const openInputCards = (
  messages: ReadonlyArray<ChatMessageResource>,
  me: string | undefined,
  /**
   * A bot's name as the room shows it, by its answer.
   */
  botNameOf: (message: ChatMessageResource) => string,
): ComposerTrayCard[] => {
  if (!me) return [];
  return messages.flatMap((message) =>
    message.agent &&
    !message.deletedAt &&
    message.agentRun?.mentionerId === me &&
    // The answer reaches the bot as its next turn: not while this one still
    // runs.
    message.agentRun?.status !== "running" &&
    message.agentRun?.status !== "paused"
      ? (message.cards ?? []).flatMap((card, cardIndex) => {
          if (card.answer) return [];
          const input = CardFormat.inputOf(CardFormat.narrow(card));
          return input
            ? [
                {
                  messageId: message.id,
                  cardIndex,
                  title: card.title,
                  block: input.block,
                  botName: botNameOf(message),
                },
              ]
            : [];
        })
      : [],
  );
};
