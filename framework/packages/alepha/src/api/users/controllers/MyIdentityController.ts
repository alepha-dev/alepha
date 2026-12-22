import { $inject, z } from "alepha";
import { $secure } from "alepha/security";
import { $action, BadRequestError, NotFoundError } from "alepha/server";
import { IdentityLinkError, ServerAuthProvider } from "alepha/server/auth";

import { RealmProvider } from "../providers/RealmProvider.ts";
import { credentialsMustChangePassword } from "../schemas/credentialsIdentityDataSchema.ts";
import { myIdentitySchema } from "../schemas/myIdentitySchema.ts";
import { passkeyProofSchema } from "../schemas/passkeyProofSchema.ts";
import { IdentityRevocationService } from "../services/IdentityRevocationService.ts";
import { MfaService } from "../services/MfaService.ts";
import { PasskeyService } from "../services/PasskeyService.ts";
import { UserService } from "../services/UserService.ts";

/**
 * Self-service sign-in methods, the "how do I get in" half of an account's
 * security page: list what is linked, add a first password, link a provider,
 * unlink one.
 *
 * Scoped to the caller throughout; see {@link MyProfileController} for why
 * that is what lets these actions carry no permission.
 *
 * **Linking a provider only starts here.** The proof is checked here and the
 * browser is sent to the provider; the identity is written by the OAuth
 * callback (`alepha/server/auth`), when it comes back.
 *
 * **A TOTP enrollment is not a sign-in method.** It is stored as an identity
 * row (see `MfaService.totpProvider`), but it is a second factor: it never
 * appears here, cannot be unlinked here, and does not count as a way in.
 * Removing it goes through `MyMfaController.disableTotp`, which asks for a
 * code, so a stolen session cannot strip 2FA through this route.
 *
 * **Neither is a passkey.** A passkey is a way in, and counts as one while it
 * is usable (see `PasskeyService.waysToSignIn`), but it is listed and removed
 * through `MyPasskeyController` only: removing it asks for proof, is
 * audited, and emails the owner. Here it reads as missing.
 */
export class MyIdentityController {
  protected readonly realmProvider = $inject(RealmProvider);
  protected readonly userService = $inject(UserService);
  protected readonly mfaService = $inject(MfaService);
  protected readonly passkeyService = $inject(PasskeyService);
  protected readonly identityRevocation = $inject(IdentityRevocationService);
  protected readonly serverAuth = $inject(ServerAuthProvider);

  protected identities(realm?: string) {
    return this.realmProvider.identityRepository(realm);
  }

  /**
   * The caller's identity rows this controller lists and unlinks: every way
   * to sign in but the TOTP enrollment and the passkeys.
   */
  protected async signInIdentities(user: { id: string; realm?: string }) {
    return this.identities(user.realm).findMany({
      where: {
        userId: { eq: user.id },
        provider: {
          notInArray: [
            this.mfaService.totpProvider,
            this.passkeyService.provider,
          ],
        },
      },
      orderBy: [{ column: "createdAt", direction: "asc" }],
    });
  }

  listMyIdentities = $action({
    method: "GET",
    path: "/users/me/identities",
    use: [$secure()],
    description: "List the caller's sign-in methods",
    schema: {
      response: z.array(myIdentitySchema),
    },
    handler: async ({ user }) => {
      const rows = await this.signInIdentities(user);

      // Projected field by field rather than spread: a spread would publish
      // `password` and `providerData` the moment someone widened the
      // response schema, and the schema is the only thing that would have
      // stopped it.
      return rows.map((identity) => ({
        id: identity.id,
        provider: identity.provider,
        providerUserId: identity.providerUserId,
        mustChangePassword:
          credentialsMustChangePassword(identity) || undefined,
        createdAt: identity.createdAt,
        updatedAt: identity.updatedAt,
      }));
    },
  });

  /**
   * Set a password on an account that has none, typically one created
   * through OAuth or an email code whose owner now wants a way in that does
   * not depend on the provider or the mailbox. Refused (400) when the realm's
   * `signIn` lists no `"password"`.
   */
  setMyFirstPassword = $action({
    method: "POST",
    path: "/users/me/identities/password",
    use: [$secure({ sessionOnly: true })],
    description: "Set a first password on an account that has none",
    schema: {
      body: z.object({
        // No length bound: the realm's `passwordPolicy` is the single source
        // of truth and `setPassword` applies it. Same reasoning as
        // `MyPasswordController`.
        password: z.text(),
        proof: passkeyProofSchema.optional(),
      }),
      response: z.object({ ok: z.boolean() }),
    },
    handler: async ({ body, user, url, cookies }) => {
      // A realm whose `signIn` lists no password takes none.
      await this.realmProvider.assertPasswordOffered(user.realm);

      const existing = await this.identities(user.realm).findOne({
        where: {
          userId: { eq: user.id },
          provider: { eq: "credentials" },
        },
      });

      /*
        This endpoint asks for no current password, which is defensible
        only while there is none to prove knowledge of. The moment a
        password exists, the same call would let anyone who walks up to an
        unlocked, signed-in browser replace it: a full account takeover
        with no credential needed.

        Changing a password therefore goes through `MyPasswordController`,
        which verifies the old one and revokes every other session, and
        removing one (`MyPasswordController.removeMyPassword`) asks for it
        too, so the two calls cannot be chained into a replacement.
      */
      if (existing?.password) {
        throw new BadRequestError(
          "This account already has a password. Use the change-password endpoint instead.",
        );
      }

      // An account that has a usable passkey proves itself with it, as it
      // does to add another passkey: a password is one more way in.
      await this.passkeyService.assertAccountProof(
        user,
        body.proof,
        url,
        cookies,
      );

      await this.userService.setPassword(user.id, body.password, user.realm);

      // As a password change does: whoever else holds a session of this
      // account stops at the next refresh, and only this one goes on.
      await this.userService.revokeSessions(user.id, user.realm, {
        except: user.sessionId,
      });
      return { ok: true };
    },
  });

  /**
   * Start adding a provider (Google, Apple...) to the caller's account.
   * Answers the URL to send this same browser to: the response's cookie is
   * what the provider's callback goes by. The callback comes back on
   * `redirect`, with `link_error` in its query when it was not added.
   *
   * Asks for the same proof as adding a passkey: it is one more way in.
   */
  linkMyIdentity = $action({
    method: "POST",
    path: "/users/me/identities/link",
    use: [$secure({ sessionOnly: true })],
    description: "Start linking a sign-in provider to the caller's account",
    schema: {
      body: z.object({
        provider: z.text(),
        redirect: z.text({ size: "long" }).optional(),
        proof: passkeyProofSchema.optional(),
      }),
      response: z.object({ url: z.text({ size: "rich" }) }),
    },
    handler: async ({ body, user, url, cookies }) => {
      const realmName = this.realmProvider.getRealm(user.realm).name;
      const offered = this.serverAuth
        .getAuthenticationProviders({ realmName })
        .some((it) => it.name === body.provider && it.type !== "CREDENTIALS");
      if (!offered) {
        throw new NotFoundError("Sign-in provider not found");
      }

      const all = await this.signInIdentities(user);
      if (all.some((identity) => identity.provider === body.provider)) {
        throw new IdentityLinkError({ reason: "held" });
      }

      await this.passkeyService.assertAccountProof(
        user,
        body.proof,
        url,
        cookies,
      );

      return {
        url: await this.serverAuth.startLink({
          provider: body.provider,
          realm: realmName,
          userId: user.id,
          redirectUri: body.redirect,
          url,
          cookies,
        }),
      };
    },
  });

  unlinkMyIdentity = $action({
    method: "DELETE",
    path: "/users/me/identities/:id",
    use: [$secure({ sessionOnly: true })],
    description: "Unlink one of the caller's sign-in methods",
    schema: {
      params: z.object({ id: z.uuid() }),
      response: z.object({ ok: z.boolean() }),
    },
    handler: async ({ params, user, url }) => {
      const repo = this.identities(user.realm);

      // Sign-in methods only: the TOTP row reads as missing, like any id the
      // caller cannot unlink here. Owner-scoped the same way: someone else's
      // identity id reads as missing, so this endpoint cannot be used to
      // probe which ids exist.
      const all = await this.signInIdentities(user);
      const target = all.find((identity) => identity.id === params.id);
      if (!target) {
        throw new NotFoundError("Sign-in method not found");
      }

      /*
        The last one never goes.

        Removing it leaves an account with no way to authenticate, not
        locked, not disabled, simply unreachable forever, from a single
        click on a page that offers no undo. There is no recovery path
        either: password reset needs a credentials identity to reset.

        Only sign-in methods count: a TOTP enrollment left alone is no way
        in, so a password beside it is still the last one. A usable passkey
        counts, one made for another host does not.
      */
      // One count with the passkey removal: a usable passkey is a way in,
      // so a password beside it is not the last one.
      const ways = await this.passkeyService.waysToSignIn(
        user.id,
        user.realm,
        url.hostname,
      );
      if (ways.filter((it) => it.id !== target.id).length === 0) {
        throw new BadRequestError(
          "This is the only way to sign in to this account. Add another before removing it.",
        );
      }

      /*
        The password does not go through here. Removing it changes what the
        account must prove from then on (`PasskeyService.proofKind` goes
        from `password` to a passkey or to nothing) and leaves "set a first
        password" open again, so it asks for the password itself:
        `MyPasswordController.removeMyPassword`. A provider identity proves
        nothing and unlinking it changes no proof, so it goes without.
      */
      if (target.provider === "credentials" && target.password) {
        throw new BadRequestError(
          "Removing the password asks for it. Use DELETE /users/me/password with the current password.",
        );
      }

      await repo.deleteById(target.id);
      await this.identityRevocation.revoke([target], user.realm);
      return { ok: true };
    },
  });
}
