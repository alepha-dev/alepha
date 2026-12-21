import type { StoredCard } from "@lore/chat/schemas";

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
   * The payload `deriveView` put on a step, if it is a card's.
   */
  public static payloadOf(card: unknown): AssistantCardStepPayload | undefined {
    return card && typeof card === "object" && "loreCard" in card
      ? (card as AssistantCardStepPayload)
      : undefined;
  }
}
