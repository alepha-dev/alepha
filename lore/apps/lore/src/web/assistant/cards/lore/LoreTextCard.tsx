import { cn } from "@alepha/ui";
import type { TraceLoreCard } from "@lore/core/schemas";
import { useI18n } from "alepha/react/i18n";

import type { LoreCardContext } from "./LoreCardContext.ts";
import LoreCardFrame from "./LoreCardFrame.tsx";
import LoreCardTitle from "./LoreCardTitle.tsx";
import LoreRef from "./LoreRef.tsx";
import { LoreWriting } from "./LoreWriting.ts";
import LoreWritingBox from "./LoreWritingBox.tsx";
import { useJustEnded } from "./useJustEnded.ts";
import { useTypedLength } from "./useTypedLength.ts";

export interface LoreTextCardProps {
  card: TraceLoreCard;
  pending: boolean;
  context: LoreCardContext;
}

/**
 * A folio a bot writes, or an epic it creates (#Q6591): its title and the
 * start of its text, written on the card as the agent writes them.
 */
const LoreTextCard = (props: LoreTextCardProps) => {
  const { tr } = useI18n();
  const { card, context, pending } = props;
  const foreign =
    card.project !== undefined && card.project !== context.projectId;
  const writing = pending && card.writing !== undefined;
  const typed = useTypedLength(LoreWriting.total(card), writing);
  const written = writing ? LoreWriting.cut(card, typed) : undefined;
  const pop = useJustEnded(pending, 700) && "lore-pop";
  const known =
    card.title ??
    (foreign ? undefined : context.titleOf(card.entity, card.number));
  // A folio updated keeps its title: the call seldom says it.
  const title = written?.title || (writing && card.title ? undefined : known);
  return (
    <LoreCardFrame
      testId="lore-text-card"
      writing={writing}
      pending={pending}
      className="px-3.5 py-2.5"
    >
      <div className="flex h-5 items-center gap-2 text-xs">
        <LoreRef
          entity={card.entity}
          number={card.number}
          projectId={context.projectId}
          projectSlug={context.projectSlug}
          foreign={foreign}
        />
        {(pending || !card.created) && (
          <span
            data-testid="job-lore-badge"
            className="text-muted-foreground font-medium"
          >
            {!card.created
              ? pending
                ? tr("assistant.card.lore.updating")
                : tr("assistant.card.lore.updated")
              : card.entity === "epic"
                ? tr("assistant.card.lore.newEpic")
                : tr("assistant.card.lore.newFolio")}
          </span>
        )}
      </div>
      <LoreCardTitle
        title={title}
        ink={pending && card.created === true}
        caret={written?.at === "title"}
      />
      {written ? (
        <LoreWritingBox written={written} />
      ) : (
        card.excerpt && (
          <p
            data-testid="lore-excerpt"
            className={cn(
              "text-muted-foreground mt-1 line-clamp-2 text-[13px] leading-5 break-words",
              pop,
            )}
          >
            {card.excerpt}
          </p>
        )
      )}
    </LoreCardFrame>
  );
};

export default LoreTextCard;
