import { JobKeyService } from "@lore/core/api";
import { CardFormat, cardSentSchema } from "@lore/core/schemas";
import { $inject, z } from "alepha";
import { $tool } from "alepha/mcp";
import { ForbiddenError } from "alepha/server";

import { ChatCardService } from "../../api/services/ChatCardService.ts";
import { ChatCredentials } from "../../api/services/ChatCredentials.ts";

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
      "A button posts its `posts` text as the member's next message to you, with no need to mention yourself in it: you then act on it with your own tools.",
      "Before a card with input, write in your answer what the member needs to choose: what you found, and for each thing you propose to create or change, what it will hold. Write it before this call: a card with input ends your turn, and the member's answer arrives as your next message. A card with buttons has a `title`, the question they answer; a button's `description` says in a few words what it does, under its label.",
      'When you recommend one of the options of an `actions` or a `choice` block, name it in the block\'s `recommended`, by its label: it shows a Recommended tag. Never write "recommended" in a label, and leave the field out when you recommend none. Options with a description are lettered A, B, C: a member may answer with the letter.',
      `A design block draws a mockup you wrote in HTML and inline CSS, ${CardFormat.MAX_DESIGN_BYTES / 1024} KB at most: use it to show a screen or a component before anyone builds it. It is a still picture: no script runs, no link opens, nothing remote loads (images are data: URLs). Draw it with Lore's theme, so it reads in light and dark, through these CSS variables: ${CardFormat.DESIGN_TOKENS.map((it) => `--${it}`).join(", ")}. The page already has --background, --foreground and --font-sans on its body. It is drawn about 550 px wide in the conversation, and at phone and desktop width at full size, so lay it out to fit any width. To ask about it, add an actions block in the same card.`,
      "A stat, table or chart names its `source`: `{ tool }` a Lore MCP tool you called in this turn, or `{ unverified }` a short label for data from outside Lore.",
    ].join(" "),
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: cardSentSchema,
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
          ? "Card shown, under what you wrote before it: the explanation belongs there, not after. Your turn ends here; the member's answer arrives as your next message."
          : "Card shown under your answer.",
      };
    },
  });
}
