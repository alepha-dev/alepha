import type { CardStatBlock as CardStatBlockData } from "../../../../schemas/cards/cardStatBlockSchema.ts";
import CardSourceLine from "./CardSourceLine.tsx";

export interface CardStatBlockProps {
  block: CardStatBlockData;
  /**
   * See `CardSourceLine`.
   */
  verified?: boolean;
}

/**
 * One figure with its label (#E249).
 */
const CardStatBlock = (props: CardStatBlockProps) => {
  const block = props.block;
  return (
    <div data-testid="card-stat">
      <p className="text-muted-foreground text-xs">{block.label}</p>
      <p className="text-foreground text-xl font-semibold tabular-nums">
        {block.value}
        {block.unit && (
          <span className="text-muted-foreground ml-1 text-sm font-normal">
            {block.unit}
          </span>
        )}
      </p>
      {block.hint && (
        <p className="text-muted-foreground text-xs">{block.hint}</p>
      )}
      <CardSourceLine source={block.source} verified={props.verified} />
    </div>
  );
};

export default CardStatBlock;
