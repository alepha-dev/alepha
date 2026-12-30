import {
  type CardBlock,
  CardFormat,
  type StoredCard,
  type UnknownCardBlock,
} from "@lore/core/schemas";
import { CardBlockView, ReferenceRows } from "@lore/core/web";
import type { ReactNode } from "react";

import CardInputNote from "./CardInputNote.tsx";

export interface CardViewProps {
  card: StoredCard;
  renderMarkdown: (markdown: string) => ReactNode;
  projectSlug?: string;
  /**
   * With the slug, the project whose items the card's references read.
   */
  projectId?: number;
  /**
   * Takes a plain click on a reference, to open the item in an inspector
   * pane beside the conversation.
   */
  onReferenceClick?: (href: string) => boolean;
  /**
   * What can be done with the card, at its top right: `CardPin`.
   */
  action?: ReactNode;
}

/**
 * A card a bot showed under its answer (#E249): its title and its blocks,
 * drawn natively. A card carries no style: Lore's theme decides.
 *
 * References in a row are one list (#Q5992), and a card holding nothing else
 * is that list under its title, with no frame around the list's own.
 *
 * Once answered, the input is gone with its question, and a card that only
 * asked draws nothing (#Q6603): the answer is posted as the member's message.
 */
const CardView = (props: CardViewProps) => {
  const narrow = CardFormat.narrow(props.card);
  const card = narrow.answer
    ? { ...narrow, blocks: CardFormat.shownBlocks(narrow) }
    : narrow;
  const { projectId, projectSlug } = props;
  const project =
    projectId !== undefined && projectSlug
      ? { projectId, projectSlug }
      : undefined;
  if (narrow.answer && !card.blocks.length) return null;
  const parts = project
    ? CardView.partsOf(card.blocks)
    : card.blocks.map((block) => ({ block }));
  const bare = parts.length === 1 && "refs" in parts[0];
  return (
    <section
      className={
        bare
          ? "relative flex max-w-xl min-w-0 flex-col gap-1.5 has-[[data-card-action]>*]:pr-8"
          : "bg-card border-border relative flex max-w-xl min-w-0 flex-col gap-3 rounded-lg border p-3 has-[[data-card-action]>*]:pr-11"
      }
      data-testid="bot-answer-card"
      aria-label={card.title}
    >
      {props.action && (
        // Its own column, whatever block comes first; none when it draws
        // nothing, as for a member who may not pin.
        <div
          data-card-action=""
          className={bare ? "absolute top-0 right-0" : "absolute top-2 right-2"}
        >
          {props.action}
        </div>
      )}
      {card.title && (
        <h4 className="text-foreground text-sm font-medium">{card.title}</h4>
      )}
      {/* Blocks have no id but their place, which never changes. */}
      {parts.map((part, index) =>
        "refs" in part ? (
          <ReferenceRows
            key={index}
            {...project!}
            items={part.refs}
            onReferenceClick={props.onReferenceClick}
          />
        ) : // Input docks in the tray above the composer (#Q5872): the message
        // keeps a line of what was asked, while it waits.
        part.block.type !== "unknown" &&
          CardFormat.INPUT_TYPES.has(part.block.type) ? (
          <CardInputNote key={index} block={part.block} title={card.title} />
        ) : (
          <CardBlockView
            key={index}
            block={part.block}
            renderMarkdown={props.renderMarkdown}
            projectSlug={projectSlug}
          />
        ),
      )}
    </section>
  );
};

type RefBlock = Extract<CardBlock, { type: "ref" }>;

type CardPart = { refs: RefBlock[] } | { block: CardBlock | UnknownCardBlock };

/**
 * The card's blocks with each run of references put together.
 */
CardView.partsOf = (
  blocks: ReadonlyArray<CardBlock | UnknownCardBlock>,
): CardPart[] => {
  const parts: CardPart[] = [];
  for (const block of blocks) {
    const last = parts.at(-1);
    if (block.type !== "ref") {
      parts.push({ block });
    } else if (last && "refs" in last) {
      last.refs.push(block);
    } else {
      parts.push({ refs: [block] });
    }
  }
  return parts;
};

export default CardView;
