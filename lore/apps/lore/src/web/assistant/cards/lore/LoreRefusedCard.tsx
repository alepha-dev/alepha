import type { TraceLoreCard } from "@lore/core/schemas";
import { useI18n } from "alepha/react/i18n";

import type { LoreCardContext } from "./LoreCardContext.ts";
import LoreCardFrame from "./LoreCardFrame.tsx";
import LoreCardTitle from "./LoreCardTitle.tsx";
import LoreRef from "./LoreRef.tsx";

export interface LoreRefusedCardProps {
  card: TraceLoreCard;
  context: LoreCardContext;
}

const LABELS = {
  quest_create: "assistant.card.lore.refused.quest_create",
  quest_update: "assistant.card.lore.refused.quest_update",
  folio_create: "assistant.card.lore.refused.folio_create",
  folio_update: "assistant.card.lore.refused.folio_update",
  epic_create: "assistant.card.lore.refused.epic_create",
  epic_update: "assistant.card.lore.refused.epic_update",
} as const;

/**
 * A quest, a folio or an epic Lore did not take, and why.
 */
const LoreRefusedCard = (props: LoreRefusedCardProps) => {
  const { tr } = useI18n();
  const { card, context } = props;
  const label = LABELS[card.tool as keyof typeof LABELS];
  return (
    <LoreCardFrame
      testId="lore-refused-card"
      writing={false}
      pending={false}
      refused
      className="px-3.5 py-2.5"
    >
      <div className="flex h-5 items-center gap-2 text-xs">
        <LoreRef
          entity={card.entity}
          number={card.number}
          projectId={context.projectId}
          projectSlug={context.projectSlug}
          foreign={
            card.project !== undefined && card.project !== context.projectId
          }
        />
        <span className="text-danger-text font-medium">
          {label ? tr(label) : card.tool}
        </span>
      </div>
      <LoreCardTitle
        title={card.title ?? context.titleOf(card.entity, card.number)}
      />
      {card.error && (
        <p
          data-testid="lore-error"
          className="text-danger-text mt-1 text-[13px] leading-5 break-words"
        >
          {card.error}
        </p>
      )}
    </LoreCardFrame>
  );
};

export default LoreRefusedCard;
