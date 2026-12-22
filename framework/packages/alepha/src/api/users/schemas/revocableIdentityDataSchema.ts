import { type Infer, z } from "alepha";

/**
 * What a provider identity keeps in `identities.providerData` when its
 * provider can revoke the link (`revokeOnUnlink`): the refresh token,
 * encrypted with the application secret. Written by
 * `IdentityRevocationService` only, and never sent to anyone.
 */
export const revocableIdentityDataSchema = z.object({
  revocationToken: z.text({ size: "rich" }),
});

export type RevocableIdentityData = Infer<typeof revocableIdentityDataSchema>;
