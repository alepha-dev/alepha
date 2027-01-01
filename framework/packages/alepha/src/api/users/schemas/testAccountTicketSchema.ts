import { type Infer, z } from "alepha";

import { testAccountSchema } from "./testAccountSchema.ts";

/**
 * What a signed sign-in link carries: the account itself, so whoever holds
 * the key declares accounts the app has never heard of, and where to land.
 */
export const testAccountTicketSchema = z.object({
  /**
   * Single use: the app records it until the ticket expires.
   */
  jti: z.string().min(8).max(64),
  /**
   * Expiry, in seconds since the epoch.
   */
  exp: z.integer(),
  /**
   * An in-app path to land on, checked by `safeRedirectPath`.
   */
  redirect: z.string().max(2048).optional(),
  account: testAccountSchema,
});

export type TestAccountTicket = Infer<typeof testAccountTicketSchema>;
