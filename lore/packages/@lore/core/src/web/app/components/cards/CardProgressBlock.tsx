import { Progress } from "@alepha/ui";

import type { CardProgressBlock as CardProgressBlockData } from "../../../../schemas/cards/cardProgressBlockSchema.ts";

export interface CardProgressBlockProps {
  block: CardProgressBlockData;
}

/**
 * A progress bar with its label and count (#E249).
 */
const CardProgressBlock = (props: CardProgressBlockProps) => {
  const block = props.block;
  const max = block.max ?? 100;
  const percent =
    max > 0 ? Math.min(100, Math.round((block.value / max) * 100)) : 0;
  return (
    <div data-testid="card-progress">
      <div className="mb-1 flex items-baseline justify-between gap-2 text-xs">
        <span className="text-foreground min-w-0 truncate">{block.label}</span>
        <span className="text-muted-foreground shrink-0 tabular-nums">
          {block.value}/{max}
        </span>
      </div>
      <Progress value={percent} aria-label={block.label} />
    </div>
  );
};

export default CardProgressBlock;
