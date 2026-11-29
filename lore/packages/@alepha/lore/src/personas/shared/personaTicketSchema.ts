import { type Infer, z } from "alepha";

import { lorePersonaSchema } from "./lorePersonaSchema.ts";

/**
 * What a sign-in ticket carries (#E186): the persona itself, the copy it is
 * for, and where to land. Signed with the copy's `LORE_PERSONA_KEY`.
 */
export const personaTicketSchema = z.object({
  v: z.literal(1),
  /**
   * The copy the ticket is for: derived from its key
   * (`PersonaTicketCodec.audienceOf`), so a ticket made for one copy fails
   * on any other even before its signature is checked.
   */
  aud: z.string().min(1).max(64),
  /**
   * Single use: the app records it until the ticket expires.
   */
  jti: z.string().min(8).max(64),
  /**
   * Issued and expiry times, in seconds since the epoch.
   */
  iat: z.integer(),
  exp: z.integer(),
  /**
   * An in-app path to land on, checked by `safeRedirectPath`.
   */
  redirect: z.string().max(2048).optional(),
  persona: lorePersonaSchema,
});

export type PersonaTicket = Infer<typeof personaTicketSchema>;
