import { $atom, z } from "alepha";

/**
 * Which legal pages this instance publishes (#Q5022): the links the footers
 * and the sign-up line draw.
 *
 * Set by the loaders of the pages that show those links (home, sign in, sign
 * up, the legal pages themselves), as `realmSettingsAtom` is, so the first
 * paint already has them. `loaded` keeps a client-side navigation from asking
 * again once the server-rendered page has answered.
 *
 * Defaults to none: an instance whose admin wrote nothing shows no link, and
 * a read that failed shows none rather than a link to a missing page.
 */
export const legalPagesAtom = $atom({
  name: "lor.legal.pages",
  schema: z.object({
    loaded: z.boolean(),
    notice: z.boolean(),
    privacy: z.boolean(),
    terms: z.boolean(),
  }),
  default: { loaded: false, notice: false, privacy: false, terms: false },
});
