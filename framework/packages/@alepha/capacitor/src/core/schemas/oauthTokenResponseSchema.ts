import { z } from "alepha";

/**
 * What `/oauth/token` answers a first-party client: an ordinary session.
 */
export const oauthTokenResponseSchema = z.object({
  access_token: z.text({ size: "rich" }),
  expires_in: z.number().optional(),
  refresh_token: z.text({ size: "rich" }).optional(),
  refresh_token_expires_in: z.number().optional(),
});
