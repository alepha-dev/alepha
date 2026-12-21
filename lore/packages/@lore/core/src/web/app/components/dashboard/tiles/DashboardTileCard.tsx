import { useStore } from "alepha/react";

import { CardFormat } from "../../../../../schemas/cards/CardFormat.ts";
import type { StoredCard } from "../../../../../schemas/cards/storedCardSchema.ts";
import { expandCommentReferences } from "../../../../../schemas/commentReferences.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import CardBlockView from "../../cards/CardBlockView.tsx";
import LoreViewer from "../../shared/element/LoreViewer.tsx";

export interface DashboardTileCardProps {
  card: StoredCard;
}

/**
 * A Bot card tile's body (#Q5928): the blocks of the card, drawn as in a
 * chat, scrolling inside the tile when they are taller. The card's title is
 * the tile's header, so it is not repeated here.
 *
 * Text goes through `LoreViewer`, not the note tile's `MarkdownView`: a
 * `ref` block is drawn as `[[#Q12]]`, which only the first turns into a
 * link.
 */
const DashboardTileCard = (props: DashboardTileCardProps) => {
  const [project] = useStore(currentProjectAtom);
  const card = CardFormat.narrow(props.card);
  const projectSlug = project?.slug ?? "";
  return (
    <div
      className="flex min-h-0 w-full min-w-0 flex-1 flex-col gap-3 overflow-x-hidden overflow-y-auto pr-[13px] pb-0.5 pl-3.5"
      data-testid="tile-card"
    >
      {card.blocks.map((block, index) => (
        <CardBlockView
          // Blocks have no id but their place, which never changes.
          key={index}
          block={block}
          projectSlug={projectSlug}
          renderMarkdown={(markdown) => (
            <LoreViewer
              // As a chat draws a card's text.
              className="text-[13px] leading-[1.45]! [&_p]:my-1.5 [&>:first-child]:mt-0 [&>:last-child]:mb-0"
              element={{
                kind: "dashboard",
                projectId: project?.id ?? 0,
                projectSlug,
              }}
              content={expandCommentReferences(markdown, {
                projectSlug,
                members: [],
              })}
            />
          )}
        />
      ))}
    </div>
  );
};

export default DashboardTileCard;
