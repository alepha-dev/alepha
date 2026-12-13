import { cn } from "@alepha/ui";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";

import { legalPagesAtom } from "../../atoms/legalPagesAtom.ts";
import type { I18n } from "../../services/I18n.ts";
import { publishedLegalLinks } from "./legalLinks.ts";

export interface LegalLinksProps {
  className?: string;
}

/**
 * The links to the instance's legal pages (#Q5022), only for the pages its
 * admin wrote. Renders nothing when there is none: a self-hosted Lore whose
 * admin wrote nothing shows no trace of them.
 */
const LegalLinks = (props: LegalLinksProps) => {
  const { tr } = useI18n<I18n, "en">();
  const router = useRouter();
  const [published] = useStore(legalPagesAtom);
  const links = publishedLegalLinks(published);

  if (links.length === 0) return null;

  return (
    <nav
      aria-label={tr("legal.nav")}
      className={cn(
        "text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 text-xs",
        props.className,
      )}
    >
      {links.map((link) => (
        <Link
          key={link.key}
          href={router.path(link.route)}
          className="hover:text-foreground transition-colors"
        >
          {tr(link.label)}
        </Link>
      ))}
    </nav>
  );
};

export default LegalLinks;
