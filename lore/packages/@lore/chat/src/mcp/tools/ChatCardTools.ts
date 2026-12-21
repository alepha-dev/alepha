import { JobKeyService } from "@lore/core/api";
import { $inject, z } from "alepha";
import { $tool } from "alepha/mcp";
import { ForbiddenError } from "alepha/server";

import { ChatCardService } from "../../api/services/ChatCardService.ts";
import { ChatCredentials } from "../../api/services/ChatCredentials.ts";
import { CardFormat } from "../../schemas/cards/CardFormat.ts";
import { cardSchema } from "../../schemas/cards/cardSchema.ts";

/**
 * `card_show` (#E249): a bot shows a card under the answer it is writing,
 * a small JSON UI of typed blocks that Lore draws natively. A chat
 * session's key only (`ChatToolPolicy.CARD_TOOL`): hidden from and refused
 * to job keys and members' own MCP clients, and always permitted in a chat,
 * whatever the bot's `tools` list, since it grants no right.
 */
export class ChatCardTools {
  protected readonly jobKeys = $inject(JobKeyService);
  protected readonly cards = $inject(ChatCardService);
  protected readonly credentials = $inject(ChatCredentials);

  card_show = $tool({
    description: [
      "Show a card under your answer: typed blocks Lore draws natively. Use it sparingly, for what prose does badly: a choice for the member to make (actions, choice, field, form), a chart, a stat or a table of figures, a list of live Lore items (ref), a diff or code. Everything else stays text in your answer.",
      "Consecutive ref blocks draw as one list, each item with its title, status and progress read live: do not write those yourself. Do not show a card for a single item your answer already names: its reference is a link there.",
      `At most ${CardFormat.MAX_CARDS} cards an answer and ${CardFormat.MAX_BLOCKS} blocks a card; at most one block taking input a card, and one card with input an answer.`,
      "A button posts its `posts` text as the member's next message to you, with no need to mention yourself in it: you then act on it with your own tools. A card with input ends your turn: stop writing once it is shown, and the member's answer arrives as your next message.",
      "A stat, table or chart names its `source`: `{ tool }` a Lore MCP tool you called in this turn, or `{ unverified }` a short label for data from outside Lore.",
    ].join(" "),
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: cardSchema,
      result: z.object({
        shown: z.boolean(),
        index: z.integer(),
        message: z.text(),
      }),
    },
    handler: async ({ params }) => {
      const key = await this.jobKeys.current();
      if (!key?.chatSessionId) {
        throw new ForbiddenError(
          "card_show is only available in a chat session",
        );
      }
      // No credential a tool answered goes on a card (#Q5896).
      const mask = await this.credentials.maskOfCall();
      const shown = await this.cards.show(
        key.chatSessionId,
        mask?.value(params) ?? params,
      );
      return {
        shown: true,
        index: shown.index,
        message: shown.input
          ? "Card shown. End your turn now; the member's answer arrives as your next message."
          : "Card shown under your answer.",
      };
    },
  });
}
