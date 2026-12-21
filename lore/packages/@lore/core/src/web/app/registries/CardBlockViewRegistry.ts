import type { ComponentType, ReactNode } from "react";

import type { CardBlock } from "../../../schemas/cards/cardBlockSchema.ts";

/**
 * What a registered block view is given (#E249): the block, and how to draw
 * Markdown as the text around the card is drawn.
 */
export interface CardBlockRendererProps {
  block: CardBlock;
  renderMarkdown: (markdown: string) => ReactNode;
  projectSlug?: string;
}

/**
 * A view per card block type (#E249, #Q5927), for a block another package
 * draws best: the app registers its job diff card for `diff` at boot. A type
 * with none is drawn plainly by `CardBlockView`, in a chat answer and on a
 * dashboard tile alike.
 */
export class CardBlockViewRegistry {
  protected readonly views = new Map<
    string,
    ComponentType<CardBlockRendererProps>
  >();

  public register(
    views: Record<string, ComponentType<CardBlockRendererProps>>,
  ): void {
    for (const [type, view] of Object.entries(views)) {
      this.views.set(type, view);
    }
  }

  /**
   * The view registered for a card block type, if any.
   */
  public get(type: string): ComponentType<CardBlockRendererProps> | undefined {
    return this.views.get(type);
  }
}
