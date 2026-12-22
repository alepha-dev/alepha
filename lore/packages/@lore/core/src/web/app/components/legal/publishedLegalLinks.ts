/**
 * The three legal pages (#Q5022), in the order every footer lists them: the
 * route each answers on, by name, and the key of its label.
 */
export const LEGAL_LINKS = [
  { key: "notice", route: "legalNotice", label: "legal.notice" },
  { key: "privacy", route: "legalPrivacy", label: "legal.privacy" },
  { key: "terms", route: "legalTerms", label: "legal.terms" },
] as const;

export type LegalLink = (typeof LEGAL_LINKS)[number];

/**
 * The links to draw for what the instance publishes: none when nothing is.
 */
export const publishedLegalLinks = (published: {
  notice: boolean;
  privacy: boolean;
  terms: boolean;
}): LegalLink[] => LEGAL_LINKS.filter((link) => published[link.key]);
