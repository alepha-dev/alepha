import { useI18n } from "alepha/react/i18n";
import { ShieldAlert } from "lucide-react";

import type { CardSource } from "../../../../schemas/cards/cardSourceSchema.ts";

export interface CardSourceLineProps {
  source?: CardSource;
}

/**
 * Where a block's numbers come from (#E249), under the block: "from
 * quest_list", or, for data from outside Lore, marked as not verified.
 */
const CardSourceLine = (props: CardSourceLineProps) => {
  const { tr } = useI18n();
  const source = props.source;
  if (!source) return null;
  if ("tool" in source) {
    return (
      <p
        className="text-muted-foreground mt-1 text-[11px]"
        data-testid="card-source"
      >
        {tr("chat.card.source.tool", { args: [source.tool] })}
      </p>
    );
  }
  return (
    <p
      className="text-warning-text mt-1 flex items-center gap-1 text-[11px]"
      data-testid="card-source-unverified"
    >
      <ShieldAlert className="size-3 shrink-0" aria-hidden="true" />
      {tr("chat.card.source.unverified", { args: [source.unverified] })}
    </p>
  );
};

export default CardSourceLine;
