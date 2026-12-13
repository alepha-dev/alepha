import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";
import { Fragment, type ReactNode } from "react";

import { legalPagesAtom } from "../../atoms/legalPagesAtom.ts";
import type { I18n } from "../../services/I18n.ts";

/**
 * The line under the sign-up form (#Q5022): creating an account accepts the
 * terms of use and the privacy policy, naming only those the instance
 * publishes. Nothing when it publishes neither.
 *
 * It is information, not a checkbox: nothing records who accepted which
 * version.
 */
const LegalConsent = () => {
  const { tr } = useI18n<I18n, "en">();
  const router = useRouter();
  const [published] = useStore(legalPagesAtom);

  const terms = (
    <Link
      href={router.path("legalTerms")}
      className="text-foreground underline"
    >
      {tr("legal.consent.terms")}
    </Link>
  );
  const privacy = (
    <Link
      href={router.path("legalPrivacy")}
      className="text-foreground underline"
    >
      {tr("legal.consent.privacy")}
    </Link>
  );

  let sentence: string;
  let links: ReactNode[];
  if (published.terms && published.privacy) {
    sentence = tr("legal.consent.both", { args: [SLOT[0], SLOT[1]] });
    links = [terms, privacy];
  } else if (published.terms) {
    sentence = tr("legal.consent.termsOnly", { args: [SLOT[0]] });
    links = [terms];
  } else if (published.privacy) {
    sentence = tr("legal.consent.privacyOnly", { args: [SLOT[0]] });
    links = [privacy];
  } else {
    return null;
  }

  // The sentence carries `$1` and `$2` where the links go, so each language
  // places them where its grammar wants. They are filled with two markers,
  // and the sentence is cut on them to put the links in their place.
  const parts = sentence.split(SLOT_PATTERN);

  return (
    <p className="text-muted-foreground mx-auto max-w-sm px-4 pb-3 text-center text-xs text-balance">
      {parts.map((part, index) => {
        const slot = SLOT.indexOf(part);
        return (
          <Fragment key={index}>{slot >= 0 ? links[slot] : part}</Fragment>
        );
      })}
    </p>
  );
};

/**
 * What `$1` and `$2` are filled with before the links replace them: two
 * control characters no translation contains.
 */
const SLOT = ["\u0001", "\u0002"];
const SLOT_PATTERN = /([\u0001\u0002])/;

export default LegalConsent;
