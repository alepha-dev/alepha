import { type Infer, z } from "alepha";

/**
 * A sign-in that left for the system browser and has not come back.
 */
export const pendingBrowserSignInSchema = z.object({
  clientId: z.string(),
  redirectUri: z.string(),
  verifier: z.string(),
  state: z.string(),
  provider: z.string(),
  realm: z.string().optional(),
  redirect: z.string(),
  startedAt: z.number(),
});

export type PendingBrowserSignIn = Infer<typeof pendingBrowserSignInSchema>;
