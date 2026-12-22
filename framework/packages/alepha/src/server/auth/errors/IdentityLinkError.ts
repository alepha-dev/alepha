import { z } from "alepha";
import { BadRequestError } from "alepha/server";

/**
 * A provider's identity was not added to a signed-in account:
 *
 * - `taken`: it already signs in another account.
 * - `held`: this account already has one of that provider.
 *
 * The OAuth callback sends `reason` back to the page, which says it in its
 * own words.
 */
export const IdentityLinkError = BadRequestError.extend({
  name: "IDENTITY_LINK_REFUSED",
  schema: z.object({ reason: z.enum(["taken", "held"]) }),
  message: "This sign-in method cannot be added to the account",
});

export type IdentityLinkError = InstanceType<typeof IdentityLinkError>;
