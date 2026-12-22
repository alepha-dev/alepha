import { $inject } from "alepha";
import { $logger } from "alepha/logger";
import { CryptoProvider, SecurityProvider } from "alepha/security";
import { ServerAuthProvider } from "alepha/server/auth";

import type { IdentityEntity } from "../entities/identities.ts";
import type { RevocableIdentityData } from "../schemas/revocableIdentityDataSchema.ts";

/**
 * Ends an account's link at the provider itself, for one that asks for it
 * (Apple: an app that deletes an account revokes its token). Without it the
 * provider still lists the application as one the person uses.
 */
export class IdentityRevocationService {
  protected readonly log = $logger();
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly security = $inject(SecurityProvider);
  protected readonly serverAuth = $inject(ServerAuthProvider);

  /**
   * What an identity keeps to be revoked later.
   */
  public async seal(refreshToken: string): Promise<RevocableIdentityData> {
    return {
      revocationToken: await this.crypto.encrypt(
        refreshToken,
        this.security.secretKey,
      ),
    };
  }

  /**
   * Revoke these identities, already removed here. Never throws: the removal
   * was asked for and is done, whatever the provider answers.
   */
  public async revoke(
    identities: Array<Pick<IdentityEntity, "provider" | "providerData">>,
    realmName?: string,
  ): Promise<void> {
    for (const identity of identities) {
      const data = identity.providerData as
        | Partial<RevocableIdentityData>
        | undefined;
      if (!data?.revocationToken) {
        continue;
      }
      try {
        await this.serverAuth
          .getProvider(identity.provider, realmName)
          ?.revoke(
            await this.crypto.decrypt(
              data.revocationToken,
              this.security.secretKey,
            ),
          );
      } catch (error) {
        this.log.warn("Failed to revoke an identity at its provider", {
          provider: identity.provider,
          error,
        });
      }
    }
  }
}
