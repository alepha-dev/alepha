import { DateTimeProvider } from "alepha/datetime";
import { ClientOnly, useInject, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import { CardFormat } from "../../../../../schemas/cards/CardFormat.ts";
import type { StoredCard } from "../../../../../schemas/cards/storedCardSchema.ts";
import { expandCommentReferences } from "../../../../../schemas/commentReferences.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import CardBlockView from "../../cards/CardBlockView.tsx";
import LoreViewer from "../../shared/element/LoreViewer.tsx";

export interface DashboardTileCardProps {
  card: StoredCard;
  /**
   * When the figures were written, or shown for a pinned card.
   */
  contentAt?: string;
  /**
   * Whether Lore copied the card itself from the answer that showed it, its
   * sources checked then.
   */
  verified?: boolean;
}

/**
 * A Bot card tile's body (#Q5928): the blocks of the card, drawn as in a
 * chat, scrolling inside the tile when they are taller. The card's title is
 * the tile's header, so it is not repeated here.
 *
 * Text goes through `LoreViewer`, not the note tile's `MarkdownView`: a
 * `ref` block is drawn as `[[#Q12]]`, which only the first turns into a
 * link.
 *
 * The line under the blocks, outside what scrolls, says how old the figures
 * are and whether Lore vouches for them (#Q5929): every other tile is
 * computed as the board loads, and this one is a snapshot. The whole tile is
 * marked, not only its sources, because a `text` or a `progress` block
 * holds figures and has no source to mark. The relative time is `ClientOnly`
 * as `DashboardTileRow`'s.
 */
const DashboardTileCard = (props: DashboardTileCardProps) => {
  const { tr, l } = useI18n();
  const dateTime = useInject(DateTimeProvider);
  const [project] = useStore(currentProjectAtom);
  const verified = props.verified === true;
  const card = CardFormat.narrow(props.card);
  const projectSlug = project?.slug ?? "";
  return (
    <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col gap-1.5">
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
            verified={verified}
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
      <p
        className="text-muted-foreground flex shrink-0 flex-wrap gap-x-1.5 px-3.5 text-[11px]"
        data-testid="tile-card-age"
      >
        {props.contentAt && (
          <ClientOnly>
            <time
              dateTime={props.contentAt}
              title={l(props.contentAt, { date: "lll" })}
            >
              {tr("dashboard.card.updated", {
                args: [dateTime.of(props.contentAt).fromNow()],
              })}
            </time>
          </ClientOnly>
        )}
        {!verified && (
          <span
            className="text-warning-text"
            data-testid="tile-card-unverified"
          >
            {tr("dashboard.card.unverified")}
          </span>
        )}
      </p>
    </div>
  );
};

export default DashboardTileCard;
