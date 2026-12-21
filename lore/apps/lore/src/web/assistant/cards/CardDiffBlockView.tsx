import type { CardBlockRendererProps } from "@lore/core/web";

import { JobDiff } from "./JobDiff.ts";
import JobDiffCard from "./JobDiffCard.tsx";

export interface CardDiffBlockViewProps extends CardBlockRendererProps {}

/**
 * A card's `diff` block (#E249), drawn by the job sessions' diff card:
 * registered on `CardBlockViewRegistry` by `LoreAssistantShell`, since `@lore/core`
 * cannot import the app's cards.
 */
const CardDiffBlockView = (props: CardDiffBlockViewProps) => {
  const block = props.block;
  if (block.type !== "diff") return null;
  return (
    <JobDiffCard
      file={JobDiff.fromPatch(block.path ?? "", block.patch)}
      defaultOpen
    />
  );
};

export default CardDiffBlockView;
