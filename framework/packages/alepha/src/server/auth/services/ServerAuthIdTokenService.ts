import { $inject, Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { InvalidCredentialsError } from "alepha/security";
import { NotFoundError, type ServerReply } from "alepha/server";
import { ServerLinksProvider } from "alepha/server/links";

import type { AuthPrimitive } from "../primitives/$auth.ts";
import type { IdTokenNonceResponse } from "../schemas/idTokenNonceResponseSchema.ts";
import type { TokenResponse } from "../schemas/tokenResponseSchema.ts";
import { IdTokenRegistry } from "./IdTokenRegistry.ts";

export interface ServerAuthIdTokenHost {
  getIdentities: () => AuthPrimitive[];
  findProvider: (
    opts: string | { provider: string; realm?: string },
  ) => AuthPrimitive | undefined;
}

/**
 * Sign-in with the ID token a native app got from the phone's own sheet, for
 * {@link ServerAuthProvider}. It ends in the account and the session the same
 * provider's browser flow ends in.
 *
 * The tokens are answered and never set as a cookie: the caller is an app
 * that keeps them itself, and a page of another site must not be able to sign
 * a browser in with somebody else's token.
 */
export class ServerAuthIdTokenService {
  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly links = $inject(ServerLinksProvider);

  public async nonce(
    host: ServerAuthIdTokenHost,
    ctx: { query: { realm?: string }; reply: ServerReply },
  ): Promise<IdTokenNonceResponse> {
    const providers = host
      .getIdentities()
      .filter(
        (it) =>
          it.nativeClientIds.length > 0 &&
          (!ctx.query.realm || it.issuer?.name === ctx.query.realm),
      )
      .map((it) => it.name);
    if (providers.length === 0) {
      throw new NotFoundError();
    }
    ctx.reply.setHeader("cache-control", "no-store");
    return {
      nonce: await this.alepha.inject(IdTokenRegistry).issue(),
      providers,
    };
  }

  public async signIn(
    host: ServerAuthIdTokenHost,
    ctx: {
      query: { provider: string; realm?: string };
      body: {
        idToken: string;
        nonce: string;
        authorizationCode?: string;
        givenName?: string;
        familyName?: string;
      };
    },
  ): Promise<TokenResponse> {
    const provider = host.findProvider(ctx.query);
    const issuer = provider?.issuer;
    if (!provider || !issuer || provider.nativeClientIds.length === 0) {
      throw new NotFoundError();
    }

    const { idToken, nonce, authorizationCode, givenName, familyName } =
      ctx.body;
    const proven = await this.alepha
      .inject(IdTokenRegistry)
      .consume(provider, idToken, nonce);
    if (!proven) {
      throw new InvalidCredentialsError();
    }

    const user = await provider.user(
      {
        provider: provider.name,
        access_token: "",
        issued_at: this.dateTime.now().unix(),
        id_token: idToken,
        refresh_token: authorizationCode
          ? await this.revocable(provider, proven.clientId, authorizationCode)
          : undefined,
      },
      // The name only, as from Apple's form: the app says it unsigned.
      {
        ...(givenName ? { given_name: givenName } : {}),
        ...(familyName ? { family_name: familyName } : {}),
        ...(givenName || familyName
          ? { name: [givenName, familyName].filter(Boolean).join(" ") }
          : {}),
      },
    );

    return {
      ...(await issuer.createToken(user)),
      provider: provider.name,
      realm: ctx.query.realm,
      user,
      api: await this.links.getUserApiLinks({ user }),
    };
  }

  /**
   * What revokes this sign-in at the provider later. Without it the person is
   * signed in all the same: they proved who they are.
   */
  protected async revocable(
    provider: AuthPrimitive,
    clientId: string,
    code: string,
  ): Promise<string | undefined> {
    try {
      return await provider.exchangeNativeCode(clientId, code);
    } catch (error) {
      this.log.warn(
        "Could not exchange a native authorization code: this sign-in will not be revoked at its provider",
        { provider: provider.name, error },
      );
      return undefined;
    }
  }
}
