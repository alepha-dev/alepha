import { CardFormat, type StoredCard } from "@lore/core/schemas";

/**
 * What `deriveView` hangs on a `card_show` step (#E249): the card it showed,
 * where it is stored, and its place among the answer's cards.
 */
export interface AssistantCardStepPayload {
  loreCard: {
    messageId: string;
    roomId: string;
    index: number;
    card: StoredCard;
    /**
     * This entry is the waiting card's input, drawn at the end of the
     * answer, rather than the card itself (#Q5914).
     */
    input?: boolean;
  };
}

/**
 * The cards a bot shows in the assistant (#E249, #Q5879): which steps are
 * `card_show` calls, and the payload `deriveView` gives them.
 */
export class AssistantCards {
  /**
   * Whether a step is a `card_show` call, by Lore's name or the MCP name an
   * agent CLI reports (`mcp__lore__card_show`).
   */
  public static isCardTool(name: string): boolean {
    return name === "card_show" || name.endsWith("__card_show");
  }

  /**
   * The card of each step, by the step's place: the one its call says it
   * stored, else, for a step that names none (an older answer's), the next
   * card no step claims, in order.
   */
  public static byStep(
    steps: ReadonlyArray<{ name: string; state: string; cardIndex?: number }>,
    cards: ReadonlyArray<StoredCard>,
  ): Map<number, number> {
    const claimed = new Set(steps.map((step) => step.cardIndex));
    const free = cards
      .map((_, index) => index)
      .filter((it) => !claimed.has(it));
    const out = new Map<number, number>();
    for (const [at, step] of steps.entries()) {
      if (!AssistantCards.isCardTool(step.name) || step.state !== "done") {
        continue;
      }
      const index = step.cardIndex ?? free.shift();
      if (index !== undefined && cards[index]) out.set(at, index);
    }
    return out;
  }

  /**
   * Whether a card still waits for the member's input.
   */
  public static waits(card: StoredCard): boolean {
    return !card.answer && !!CardFormat.inputOf(CardFormat.narrow(card));
  }

  /**
   * What is drawn of a card where the bot showed it (#Q5914): the whole of
   * it, unless it waits, when its question is said once. While the turn
   * runs that is the card's title, or the note when it has none; once
   * `asking`, it is the input panel at the end of the answer, and the card
   * keeps its other blocks alone, or nothing at all. Once answered, a card
   * that only asked is gone (#Q6603), and `CardView` draws another one's
   * blocks: the answer is the member's own message.
   */
  public static shown(
    card: StoredCard,
    asking: boolean,
  ): StoredCard | undefined {
    const blocks = CardFormat.shownBlocks(card);
    if (card.answer && !blocks.length) return undefined;
    if (!AssistantCards.waits(card)) return card;
    if (!asking && !card.title) return card;
    const { title: _title, ...rest } = card;
    if (!asking) return { ...card, blocks };
    return blocks.length ? { ...rest, blocks } : undefined;
  }

  /**
   * The payload `deriveView` put on a step, if it is a card's.
   */
  public static payloadOf(card: unknown): AssistantCardStepPayload | undefined {
    return card && typeof card === "object" && "loreCard" in card
      ? (card as AssistantCardStepPayload)
      : undefined;
  }
}
