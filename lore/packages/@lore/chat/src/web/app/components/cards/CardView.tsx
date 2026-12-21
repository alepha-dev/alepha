import type { ReactNode } from "react";

import { CardFormat } from "../../../../schemas/cards/CardFormat.ts";
import type { StoredCard } from "../../../../schemas/cards/storedCardSchema.ts";
import CardBlockView from "./CardBlockView.tsx";
import CardInputNote from "./CardInputNote.tsx";

export interface CardViewProps {
  card: StoredCard;
  renderMarkdown: (markdown: string) => ReactNode;
  projectSlug?: string;
}

/**
 * A card a bot showed under its answer (#E249): its title and its blocks,
 * drawn natively. A card carries no style: Lore's theme decides.
 */
const CardView = (props: CardViewProps) => {
  const card = CardFormat.narrow(props.card);
  return (
    <section
      className="bg-card border-border flex max-w-xl min-w-0 flex-col gap-3 rounded-lg border p-3"
      data-testid="bot-answer-card"
      aria-label={card.title}
    >
      {card.title && (
        <h4 className="text-foreground text-sm font-medium">{card.title}</h4>
      )}
      {card.blocks.map((block, index) =>
        // Input docks in the tray above the composer (#Q5872): the message
        // keeps a line of what was asked, then of the answer.
        block.type !== "unknown" && CardFormat.INPUT_TYPES.has(block.type) ? (
          <CardInputNote
            key={index}
            block={block}
            title={card.title}
            answer={card.answer}
          />
        ) : (
          <CardBlockView
            // Blocks have no id but their place, which never changes.
            key={index}
            block={block}
            renderMarkdown={props.renderMarkdown}
            projectSlug={props.projectSlug}
          />
        ),
      )}
    </section>
  );
};

export default CardView;
