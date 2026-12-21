import { cn } from "@alepha/ui";

import LoreLogoAnimated from "./LoreLogoAnimated.tsx";

export interface LoreLensProps {
  /**
   * The slot it takes in the line: `size-3.5` by default, a spinner's. The
   * mark itself is drawn 30% larger than its slot, centred on it.
   */
  className?: string;
}

/**
 * A bot at work: the Lore companion's lens, glancing and blinking inside her
 * turning dial, in place of a spinner (#Q5905).
 *
 * Hidden from assistive technology: the line it sits in says what the bot is
 * doing, in words.
 */
const LoreLens = (props: LoreLensProps) => (
  <span
    aria-hidden="true"
    data-testid="lore-lens"
    className={cn("relative block size-3.5 shrink-0", props.className)}
  >
    <LoreLogoAnimated
      lens
      className="pointer-events-none absolute -start-[15%] -top-[15%] size-[130%] max-w-none"
    />
  </span>
);

export default LoreLens;
