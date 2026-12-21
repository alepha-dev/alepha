import type { AiChatConfirmCardProps, AiChatToolLabel } from "@alepha/ui/ai";
import type { ComponentType } from "react";
import type { ReactNode } from "react";

import type { CardBlock } from "../../../schemas/cards/cardBlockSchema.ts";

/**
 * What a block view the app registers is given (#E249): the block, and
 * how to draw Markdown as the answer's text is drawn.
 */
export interface CardBlockRendererProps {
  block: CardBlock;
  renderMarkdown: (markdown: string) => ReactNode;
  projectSlug?: string;
}

/**
 * How an agent's answer reads in a room (#E161, #Q3956): a label per tool
 * for the trace line, a confirmation card per write, and a view per card
 * block type another package draws (#E249).
 *
 * They are the assistant's, which lives in the app because its tools span
 * every package; `@lore/chat` imports core only, so the app registers its
 * existing labels and cards here at boot. A tool with no card of its own
 * gets the registered fallback card, else the framework's generic one, and
 * one with no label its name.
 */
export class BotUiRegistry {
  protected readonly cards = new Map<
    string,
    ComponentType<AiChatConfirmCardProps>
  >();
  protected fallback?: ComponentType<AiChatConfirmCardProps>;
  protected readonly blocks = new Map<
    string,
    ComponentType<CardBlockRendererProps>
  >();
  protected labelHook: () => AiChatToolLabel = () => (name) => name;

  public register(contribution: {
    cards?: Record<string, ComponentType<AiChatConfirmCardProps>>;
    /**
     * The card of every write with none in `cards` (#Q4631): one card that
     * titles the call from its input.
     */
    card?: ComponentType<AiChatConfirmCardProps>;
    /**
     * A hook returning the labeller: it may read the language.
     */
    useToolLabel?: () => AiChatToolLabel;
    /**
     * A view per card block type (#E249), for a block another package
     * draws best (a diff, by the app's job diff card). A type with none
     * is drawn plainly by `CardBlockView`.
     */
    blocks?: Record<string, ComponentType<CardBlockRendererProps>>;
  }): void {
    for (const [type, view] of Object.entries(contribution.blocks ?? {})) {
      this.blocks.set(type, view);
    }
    for (const [name, card] of Object.entries(contribution.cards ?? {})) {
      this.cards.set(name, card);
    }
    if (contribution.card) {
      this.fallback = contribution.card;
    }
    if (contribution.useToolLabel) {
      this.labelHook = contribution.useToolLabel;
    }
  }

  public card(name: string): ComponentType<AiChatConfirmCardProps> | undefined {
    return this.cards.get(name) ?? this.fallback;
  }

  /**
   * The view registered for a card block type, if any (#E249).
   */
  public block(
    type: string,
  ): ComponentType<CardBlockRendererProps> | undefined {
    return this.blocks.get(type);
  }

  /**
   * The registered labeller's hook: set at boot, so the same hook runs on
   * every render.
   */
  public toolLabelHook(): () => AiChatToolLabel {
    return this.labelHook;
  }
}
