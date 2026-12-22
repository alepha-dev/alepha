import { cn } from "@alepha/ui";
import { useStore } from "alepha/react";

import { legalPagesAtom } from "../../atoms/legalPagesAtom.ts";
import LegalLinks from "./LegalLinks.tsx";
import { publishedLegalLinks } from "./publishedLegalLinks.ts";

export interface LegalFooterProps {
  /**
   * Classes for the band once it carries links: the signed-out home hides
   * it on a phone, where the links ride in the bar it pins to the bottom.
   */
  className?: string;
}

/**
 * The footer band of the ruled pages (the signed-out home, the board): `h-4`
 * under its own line, the margin the rails leave left and right, until the
 * instance publishes a legal page (#Q5022). Then it grows just enough to
 * carry the links, set between the rails.
 */
const LegalFooter = (props: LegalFooterProps) => {
  const [published] = useStore(legalPagesAtom);

  if (publishedLegalLinks(published).length === 0) {
    return <footer className="h-4 shrink-0 border-t" />;
  }

  return (
    <footer className={cn("shrink-0 border-t px-8 py-2", props.className)}>
      <LegalLinks className="justify-center" />
    </footer>
  );
};

export default LegalFooter;
