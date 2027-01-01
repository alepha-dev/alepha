import { $context, AlephaError } from "alepha";
import {
  AlephaApiKeys,
  ApiKeyNotifications,
  ApiKeyService,
} from "alepha/api/keys";
import {
  AlephaOAuth,
  OAuthChallengeService,
  OAuthClientService,
  OAuthJobs,
  oauthOptions,
  OAuthScopeResolver,
} from "alepha/api/oauth";
import { $parameter, AlephaApiParameters } from "alepha/api/parameters";
import { AlephaApiVerification } from "alepha/api/verifications";
import { mcpStreamableHttpOptions } from "alepha/mcp";
import type { Repository } from "alepha/orm";
import {
  $issuer,
  $permission,
  type IssuerPrimitive,
  type IssuerPrimitiveOptions,
  type IssuerResolver,
  SecurityProvider,
  type SigningConfig,
  type UserAccount,
} from "alepha/security";
import {
  $auth,
  $authApple,
  $authCredentials,
  $authFacebook,
  $authFranceConnect,
  $authGithub,
  $authGoogle,
  $authMicrosoft,
  type AuthPrimitive,
  type Credentials,
  type LinkAccountOptions,
  type WithCodeSignInFn,
  type WithLinkFn,
  type WithLoginFn,
  type WithPasskeyFn,
  type WithSecondFactorFn,
} from "alepha/server/auth";

import {
  codeOnlySettingsOf,
  type RealmAuthSettings,
  type RealmRuntimeSettings,
  realmRuntimeSettingsSchema,
  withoutCodeOnlySettings,
} from "../atoms/realmAuthSettingsAtom.ts";
import { SessionAudits } from "../audits/SessionAudits.ts";
import { UserAudits } from "../audits/UserAudits.ts";
import { AdminAvatarController } from "../controllers/AdminAvatarController.ts";
import { MyAvatarController } from "../controllers/MyAvatarController.ts";
import { TestAccountController } from "../controllers/TestAccountController.ts";
import type { identities } from "../entities/identities.ts";
import type { sessions } from "../entities/sessions.ts";
import { DEFAULT_USER_REALM_NAME, type users } from "../entities/users.ts";
import { UserJobs } from "../jobs/UserJobs.ts";
import { UserNotifications } from "../notifications/UserNotifications.ts";
import {
  RealmProvider,
  type RegistrationPreAuthorizationFn,
} from "../providers/RealmProvider.ts";
import { AvatarPermissions } from "../services/AvatarPermissions.ts";
import { CodeSignInService } from "../services/CodeSignInService.ts";
import { MfaService } from "../services/MfaService.ts";
import { PasskeyService } from "../services/PasskeyService.ts";
import { SessionService } from "../services/SessionService.ts";
import { TestAccountService } from "../services/TestAccountService.ts";
import { UserStorage } from "../storage/UserStorage.ts";

export type RealmPrimitive = IssuerPrimitive &
  WithCodeSignInFn &
  WithLinkFn &
  WithLoginFn &
  WithPasskeyFn &
  WithSecondFactorFn;

/**
 * Already configured realm for user management.
 *
 * Realm contains two roles: `admin` and `user`.
 *
 * - `admin`: Has full access to all resources and permissions.
 * - `user`: Has access to their own resources and permissions, but cannot access admin-level resources.
 *
 * Realm uses session management for handling user sessions.
 *
 * Environment Variables:
 * - `APP_SECRET`: Secret key for signing tokens (if not provided in options).
 */

export const $realm = (options: RealmOptions = {}): RealmPrimitive => {
  const { alepha } = $context();
  const sessionService = alepha.inject(SessionService);
  const securityProvider = alepha.inject(SecurityProvider);
  const realmProvider = alepha.inject(RealmProvider);
  const mfaService = alepha.inject(MfaService);
  const passkeyService = alepha.inject(PasskeyService);
  const codeSignInService = alepha.inject(CodeSignInService);

  const name = options.issuer?.name ?? DEFAULT_USER_REALM_NAME;

  // Merge features with defaults
  const features: RealmFeatures = {
    notifications: false,
    apiKeys: false,
    oauth: false,
    parameters: false,
    avatars: false,
    testAccounts: false,
    ...options.features,
  };

  // `verifyEmailRequired`, `verifyPhoneRequired` and `resetPasswordAllowed`
  // need `features.notifications` to send their codes. That used to be
  // reconciled here by overwriting all three with `false`; it is now refused
  // by `RealmProvider.register` instead, see the note on
  // `assertNotificationsCoverSettings` for why silence was the wrong answer.
  // The check lives there rather than here so a realm registered straight
  // through the provider, as the tests do, is held to the same rule.
  const realmRegistration = realmProvider.register(name, options);

  // -------------------------------------------------------------------------------------------------------------------

  // Enable features based on configuration
  // Each feature registers its wrapper service which internally uses the module primitives

  if (features.avatars) {
    alepha.with(UserStorage);
    // The endpoints too, not just the storage they use. While they sat on the
    // always-registered `MyProfileController`, its `$inject(UserStorage)`
    // pulled the storage in anyway and both routes answered on every realm,
    // so this flag gated nothing observable, and the account UI showed an
    // avatar picker whether or not the realm wanted one.
    alepha.with(MyAvatarController);
    // The operator-side pair, on the same flag: a realm without avatars has
    // no admin endpoints for them, and the admin UI's control hides itself
    // because an unregistered action is absent from `/api/_links`.
    alepha.with(AvatarPermissions);
    alepha.with(AdminAvatarController);
  }

  // Infrastructure, not features: registered whatever `features` says. The
  // user and session audit types are a security baseline, and `UserJobs`
  // holds the only thing that deletes session rows, so a realm without it
  // grows its `sessions` table forever. `RealmFeatures` has no key for either.
  alepha.with(UserAudits);
  alepha.with(SessionAudits);
  alepha.with(UserJobs);

  if (features.notifications) {
    alepha.with(UserNotifications);
    alepha.with(AlephaApiVerification);
  }

  // -------------------------------------------------------------------------------------------------------------------

  // Collect custom resolvers that will be registered during $issuer.onInit()
  // This ensures they are registered AFTER the realm is created (not on the default test realm)
  const customResolvers: IssuerResolver[] = [
    ...(options.issuer?.resolvers ?? []),
  ];

  // Enable API key authentication - must be added to customResolvers before $issuer() call
  if (features.apiKeys) {
    alepha.with(AlephaApiKeys);
    // The expiry notice, when there is a mailer to send it with.
    if (features.notifications) {
      alepha.with(ApiKeyNotifications);
    }
    const apiKeyService = alepha.inject(ApiKeyService);
    customResolvers.push(
      apiKeyService.createResolver({
        // Keys must die with their account, and must never grant more than
        // the owner currently holds, so a demotion takes effect immediately
        // instead of waiting for every outstanding key to expire.
        resolveOwner: async (userId) => {
          const user = await realmProvider
            .userRepository(name)
            .findById(userId);
          if (!user) {
            return undefined;
          }
          return { enabled: user.enabled === true, roles: user.roles };
        },
      }),
    );
  }

  // Filled in below when the oauth feature is on; read lazily by the issuer.
  let scopeResolver: OAuthScopeResolver | undefined;

  const realm: RealmPrimitive = $issuer({
    ...options.issuer,
    name,
    secret: options.secret ?? securityProvider.secretKey,
    signing: options.signing,
    resolvers: customResolvers,
    roles: options.issuer?.roles ?? [
      {
        name: "admin",
        permissions: [
          {
            name: "*",
          },
        ],
      },
      {
        name: "user",
        default: true,
        permissions: [
          {
            name: "*",
            ownership: true,
            exclude: ["admin:*"],
          },
        ],
      },
    ],
    settings: {
      accessToken: {
        expiration: [15, "minutes"],
      },
      refreshToken: {
        expiration: [30, "days"],
      },
      // Every hook names its realm. Without it the default realm's tables
      // were used, and a refresh token minted by another realm was accepted
      // by this issuer, which then signed an access token for a foreign user.
      onCreateSession: async (user, config) => {
        return sessionService.createSession(
          user,
          config.expiresIn,
          name,
          config.clientId,
          config.scopes,
          config.resource,
        );
      },
      onRefreshSession: async (refreshToken) => {
        return sessionService.refreshSession(refreshToken, name);
      },
      onDeleteSession: async (refreshToken) => {
        await sessionService.deleteSession(refreshToken, name);
      },
      // An OAuth grant's scopes, turned into the permission list its tokens
      // are limited to. The resolver reads `oauthOptions` at every mint: the
      // application sets its scope declarations after the realm is created,
      // and a changed declaration must apply at the next refresh. Without the
      // oauth feature there is no resolver and a grant narrows nothing.
      resolveScopePermissions: (scopes) => scopeResolver?.resolve(scopes),
      ...options.issuer?.settings,
    },
  });

  $permission({
    name: "admin:access",
  });

  // -------------------------------------------------------------------------------------------------------------------

  // Enable the OAuth 2.1 authorization server.
  // The OAuth module is realm-agnostic: it mints access tokens through an
  // issuer handed to it via `registerIssuer`. Here we register the realm's own
  // issuer plus a loader that maps a `users` row to a `UserAccount`.
  if (features.oauth) {
    alepha.with(AlephaOAuth);
    const oauthService = alepha.inject(OAuthClientService);
    scopeResolver = alepha.inject(OAuthScopeResolver);

    // Point the OAuth controller at this realm so its endpoints mint tokens
    // through the issuer we register below. Merge with the current value so a
    // caller-configured `resource` path is preserved.
    const currentOAuthOptions =
      alepha.get(oauthOptions) ?? oauthOptions.options.default;
    alepha.set(oauthOptions, { ...currentOAuthOptions, realm: name });

    const loadUser = async (userId: string) => {
      const user = await sessionService.users(name).findOne({
        where: { id: { eq: userId }, realm: name },
      });
      if (!user) {
        throw new AlephaError(`User '${userId}' not found in realm '${name}'`);
      }
      const composedName =
        [user.firstName, user.lastName]
          .filter((s): s is string => !!s?.trim())
          .join(" ")
          .trim() || undefined;
      return {
        id: user.id,
        roles: user.roles,
        name: composedName,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        emailVerified: user.emailVerified,
        username: user.username,
        picture: user.picture,
        realm: name,
      };
    };

    oauthService.registerIssuer(name, realm, loadUser);

    /*
      The other half of the same seam. `OAuthJobs.purgeAbandonedClients`
      deletes registrations nobody ever authorized, and "nobody authorized
      it" is a question about `sessions` - which is this module's table, not
      the OAuth module's. `api/users` already depends on `api/oauth`, so the
      dependency runs the way it already runs and the probe is handed over
      rather than imported back.
    */
    oauthService.registerSessionProbe(async (clientIds) => {
      const rows = await realmProvider.sessionRepository(name).findMany({
        where: { clientId: { inArray: clientIds } },
        columns: ["clientId"],
      });
      return new Set(
        rows
          .map((row) => row.clientId)
          .filter((id): id is string => typeof id === "string"),
      );
    });

    // The cleanup itself. A module variant, like `UserJobs`: a job that
    // mounted itself would run in every application that merely imports the
    // OAuth module.
    alepha.with(OAuthJobs);

    // Tell the MCP Streamable HTTP transport to challenge unauthenticated
    // requests with an RFC 9728 401 (`WWW-Authenticate`), so MCP clients
    // can discover this OAuth server. Decoupled: the transport never
    // imports the OAuth module, it just reads its own options atom.
    // Harmless when no MCP transport is mounted; the atom is simply set.
    const currentMcpOptions =
      alepha.get(mcpStreamableHttpOptions) ??
      mcpStreamableHttpOptions.options.default;
    alepha.set(mcpStreamableHttpOptions, {
      ...currentMcpOptions,
      requireAuth: true,
    });

    // And tell it what its challenges say: the `scope` of a 401, and a
    // 403 `insufficient_scope` when a wider grant would let the call through.
    // Through the transport's hook, for the same reason as above.
    const challenges = alepha.inject(OAuthChallengeService);
    alepha.events.on("mcp:auth:challenge:before", (payload) => {
      if (!payload.user || !payload.permissions) {
        payload.challenge.scope = challenges.unauthorizedScope();
        return;
      }
      const stepUp = challenges.stepUp(
        payload.user as UserAccount,
        payload.permissions,
      );
      if (stepUp) {
        payload.challenge.scope = stepUp.scope;
        payload.challenge.description = stepUp.description;
      }
    });
  }

  realm.link = (name: string) => {
    return (ctx: LinkAccountOptions) =>
      sessionService.link(name, ctx.user, realm.name, ctx.revocationToken);
  };

  realm.linkTo = (name: string, userId: string) => {
    return (ctx: LinkAccountOptions) =>
      sessionService.linkTo(
        name,
        ctx.user,
        userId,
        realm.name,
        ctx.revocationToken,
      );
  };

  // Second factor. Filled the same way as `login` and `link`: the login route
  // lives in `alepha/server/auth` and must not import this module, so the
  // realm hands it three closures instead.
  realm.secondFactor = (user) => mfaService.methodsFor(user.id, realm.name);

  realm.startSecondFactor = (user, method) =>
    mfaService.start(user.id, method, realm.name);

  realm.verifySecondFactor = (user, method, code) =>
    mfaService.verify(user.id, method, code, realm.name);

  realm.deviceTrust = (user) => mfaService.deviceTrustDays(user, realm.name);

  // Compose display name from first+last for OIDC `name` claim. Without
  // this, credentials-registered users appear as "Anonymous User". Shared by
  // the password and the passkey sign-in, so both name the user alike.
  const toAccount = (user: {
    firstName?: string | null;
    lastName?: string | null;
  }) => {
    const composedName =
      [user.firstName, user.lastName]
        .filter((s): s is string => !!s?.trim())
        .join(" ")
        .trim() || undefined;
    return { ...user, name: composedName };
  };

  realm.login = (name: string) => {
    return async (credentials: Credentials) => {
      const user = await sessionService.login(
        name,
        credentials.username,
        credentials.password,
        realm.name,
      );
      return toAccount(user) as UserAccount;
    };
  };

  // Passkey sign-in. The routes live in `alepha/server/auth` beside the
  // password login; the realm hands them the options and the verification.
  realm.passkeyOptions = (context) =>
    passkeyService.signInOptions(realm.name, context.url, {
      userId: context.userId,
      requireUserVerification: context.requireUserVerification,
    });

  // A passkey is one more way to clear a step TOTP or an email code raised:
  // it never raises one (`secondFactor` above does not look at passkeys).
  realm.hasPasskey = (user, context) =>
    passkeyService.hasUsablePasskey(user.id, realm.name, context.url);

  realm.verifyPasskey = async (credential, context) => {
    const { user, userVerified } = await sessionService.loginWithPasskey(
      credential,
      context,
      realm.name,
    );
    return { user: toAccount(user) as UserAccount, userVerified };
  };

  // Sign-in by email code. The routes live in `alepha/server/auth` beside
  // the password login; the realm hands them the send and the verify.
  realm.startCodeSignIn = (email, context) =>
    codeSignInService.start(email, realm.name, context);

  realm.startSignIn = (identifier, context) =>
    codeSignInService.startSignIn(identifier, realm.name, context);

  realm.verifyCodeSignIn = async (email, code, context) => {
    const signedIn = await sessionService.loginWithCode(
      email,
      code,
      realm.name,
      context.client,
    );
    // A new address on a realm that asks for more: the profile step
    // creates the account (`completeCodeSignUp`).
    if ("pending" in signedIn) {
      return signedIn;
    }
    return toAccount(signedIn) as UserAccount;
  };

  realm.completeCodeSignUp = async (email, profile) =>
    toAccount(
      await sessionService.completeCodeSignUp(email, profile, realm.name),
    ) as UserAccount;

  const identities = options.identities ?? {
    credentials: true,
  };

  if (identities) {
    const auth: Record<string, AuthPrimitive> = {};
    if (identities.credentials) {
      auth.credentials = $authCredentials(realm);
    } else if (
      !realmProvider.offersSignIn(realmRegistration.settings, "code")
    ) {
      // if credentials auth is disabled, disable registration as well,
      // unless the realm signs in by email code: the code is the sign-up.
      realmRegistration.settings.registrationAllowed = false;
    }

    if (identities.google) {
      auth.google = $authGoogle(realm);
    }

    if (identities.github) {
      auth.github = $authGithub(realm);
    }

    if (identities.apple) {
      auth.apple = $authApple(realm);
    }

    if (identities.facebook) {
      auth.facebook = $authFacebook(realm);
    }

    if (identities.microsoft) {
      auth.microsoft = $authMicrosoft(realm);
    }

    if (identities.franceconnect) {
      auth.franceconnect = $authFranceConnect(realm);
    }

    alepha.with(() => auth);
  }

  // Always registered, whatever `signIn` says (a realm with
  // `features.parameters` can turn it on at runtime): a session cookie names
  // its provider, and one naming a provider that is not registered is dropped
  // on the next request. It has no login button of its own.
  alepha.with(() => ({
    passkey: $auth({ name: "passkey", issuer: realm, passkey: true }),
  }));

  // The same for the email code, whatever `signIn` says: its session cookie
  // names `code`. The routes answer 404 while `signIn` does not list it.
  alepha.with(() => ({
    code: $auth({ name: "code", issuer: realm, code: true }),
  }));

  // Nothing of it exists in an app that did not ask: no route, no variable.
  if (features.testAccounts) {
    alepha.with(TestAccountController);
    alepha.with(() => ({
      testAccount: $auth({
        name: TestAccountService.PROVIDER,
        issuer: realm,
        testAccount: true,
      }),
    }));
  }

  if (features.parameters) {
    alepha.with(AlephaApiParameters);
    const settingsParam = $parameter({
      name: `api.realms.${name}`,
      description: `Authentication and registration settings for realm "${name}"`,
      // Every setting but the code-only ones (`realmCodeOnlySettingKeys`):
      // a stored row wins over the code, so a key that decides who an account
      // is or what it may do never lives in one.
      schema: realmRuntimeSettingsSchema,
      default: withoutCodeOnlySettings(realmRegistration.settings),
      // A row stored before `signIn` replaced `passkeys`: without this, the
      // automatic migration would strip `passkeys` and leave no `signIn`,
      // silently turning passkey sign-in off where it was "optional". Rows
      // already carrying `signIn` keep it.
      migrate: (old) => {
        const { passkeys, ...rest } = (old ?? {}) as Record<string, unknown> &
          Partial<RealmAuthSettings>;
        // Over the compiled settings, as the automatic migration's own merge
        // does, so a row that also lacks another key still migrates here.
        // A row written before the code-only keys left the parameter drops
        // them: the realm reads them from the code.
        return withoutCodeOnlySettings({
          ...realmRegistration.settings,
          ...rest,
          signIn:
            rest.signIn ??
            (passkeys === "optional" ? ["password", "passkey"] : ["password"]),
        }) as RealmRuntimeSettings;
      },
      // The checks the boot runs on the compiled settings, on every save of
      // the stored row, so an admin cannot turn on what would not boot.
      validate: (value) =>
        realmProvider.assertSignInSettings(
          name,
          {
            ...value,
            ...codeOnlySettingsOf(realmRegistration.settings),
          } as RealmAuthSettings,
          realmRegistration.features,
          realmRegistration.oauth,
        ),
    });
    realmRegistration.settingsParameter = settingsParam;
    alepha.with(() => ({ [`realmSettings_${name}`]: settingsParam }));
  }

  return realm;
};

// ---------------------------------------------------------------------------------------------------------------------

/**
 * The surfaces a realm turns on.
 *
 * **A feature flag gates a surface, not infrastructure.** Every flag here adds
 * screens or endpoints a user can see, and an application turns one on because
 * it wants the feature. Jobs and audits add neither: an audit trail nobody
 * asked for is a security baseline, and a session table nobody purges is a
 * leak. So the realm always registers its audit types and its session purge,
 * independently of optional features.
 */
export interface RealmFeatures {
  /**
   * Enable notification system for password reset, verification emails, etc.
   *
   * Registers the notifications module itself, so there is nothing to add to
   * your application's `imports` alongside it.
   *
   * Required by `settings.verifyEmailRequired`,
   * `settings.verifyPhoneRequired` and `settings.resetPasswordAllowed`,
   * each completes by sending a code, so a realm that sets one of them with
   * this off is refused at boot rather than run with the setting ignored.
   *
   * @default false
   */
  notifications?: boolean;

  /**
   * Enable API key authentication for programmatic access.
   *
   * When enabled, users can create API keys to access protected endpoints
   * without using JWT tokens. API keys are useful for:
   * - Programmatic access (CLI tools, scripts)
   * - Long-lived authentication tokens
   * - Third-party integrations (MCP servers)
   *
   * API keys can be passed via:
   * - Query parameter: `?api_key=ak_xxx`
   * - Bearer header: `Authorization: Bearer ak_xxx`
   *
   * @default false
   */
  apiKeys?: boolean;

  /**
   * Enable the OAuth 2.1 authorization server.
   *
   * Exposes RFC 9728 / RFC 8414 metadata, RFC 7591 dynamic client
   * registration, and PKCE authorize/token endpoints so MCP clients
   * (e.g. Claude) can connect to a protected `/mcp` endpoint without an
   * API key in the query string.
   *
   * @default false
   */
  oauth?: boolean;

  /**
   * Enable runtime configuration management.
   *
   * Allows configuring realm settings at runtime with versioning and scheduled activation.
   *
   * @default false
   */
  parameters?: boolean;

  /**
   * Enable avatar uploads for user profiles.
   *
   * @default false
   */
  avatars?: boolean;

  /**
   * Let accounts named by the environment sign in with no password: for
   * browser tests, local work and demo copies.
   *
   * The flag alone opens nothing. `TEST_ACCOUNTS`, a JSON list, puts a picker
   * on the sign-in page of a server bound to a loopback address, and is
   * refused on any other. `TEST_ACCOUNTS_KEY` lets a deployed copy take signed
   * links, one use each.
   *
   * An app's own setup of such an account goes in the
   * `testAccount:signIn:before` hook.
   *
   * @default false
   */
  testAccounts?: boolean;
}

// ---------------------------------------------------------------------------------------------------------------------

export interface RealmOptions {
  /**
   * Secret key for signing tokens.
   *
   * If not provided, the secret from the SecurityProvider will be used (usually from the APP_SECRET environment variable).
   */
  secret?: string;

  /**
   * Asymmetric signing config for this realm's tokens (OIDC provider mode).
   * When set, issued tokens are signed asymmetrically and the public keys are
   * JWKS-publishable. Default is HS256 via `secret`.
   */
  signing?: SigningConfig;

  /**
   * Issuer configuration options.
   *
   * It's already pre-configured for user management with admin and user roles.
   */
  issuer?: Partial<IssuerPrimitiveOptions>;

  /**
   * Override entities.
   */
  entities?: {
    users?: Repository<typeof users.schema>;
    identities?: Repository<typeof identities.schema>;
    sessions?: Repository<typeof sessions.schema>;
  };

  settings?: Partial<RealmAuthSettings>;

  /**
   * Let SPECIFIC addresses register while `settings.registrationAllowed` is
   * `false`, instead of the realm being open to everyone or to nobody.
   *
   * Consulted only when registration is closed, at both entry points that
   * can create an account: credentials registration and OAuth first login.
   * An app that invites by email fills this with "was this address invited";
   * an app that does not leaves it unset and nothing changes.
   *
   * ```ts
   * $realm({
   *   settings: { registrationAllowed: false },
   *   isPreAuthorized: (context) =>
   *     this.alepha
   *       .inject(InvitationRegistrationService)
   *       .preAuthorize(context),
   * });
   * ```
   *
   * @see RegistrationPreAuthorizationFn for what it is handed and what it
   * may answer, and for the three bypasses it deliberately is not.
   */
  isPreAuthorized?: RegistrationPreAuthorizationFn;

  /**
   * Make the FIRST account created in this realm an administrator, and keep
   * registration reachable until that account exists.
   *
   * For a self-hosted instance an operator just started on their own
   * machine: they run the container, they register, and from that moment
   * they own it. There is no seed command, no `ADMIN_PASSWORD` in shell
   * history, and no password in `docker inspect`.
   *
   * Two behaviours, and the second is a guard rather than the main path:
   *
   * - **The first account lands `admin`.** {@link isPreAuthorized} cannot do
   *   this: `admin` is a persisted role granted only from `adminEmails` /
   *   `adminUsernames`. The account promoted is the OLDEST row in the realm,
   *   which is what makes two concurrent registrations produce exactly one
   *   administrator rather than two or none.
   * - **A closed realm stays reachable while empty.** So an operator who
   *   sets `registrationAllowed: false` on a fresh instance does not brick
   *   it, with the only account that could reopen it now uncreatable. It
   *   logs at warn whenever it fires, because it loosens a setting that was
   *   explicitly asked for.
   *
   * The framework also warns at boot while no account exists, which is what
   * answers the window between starting the instance and finishing setup.
   *
   * ⚠️ **Refused on serverless.** A freshly deployed Worker with an empty
   * users table would hand admin to whoever registered first, and the lookup
   * would run on every isolate forever.
   *
   * @default undefined (nothing changes)
   */
  bootstrapFirstUser?: boolean;

  identities?: {
    credentials?: true;
    google?: true;
    github?: true;
    apple?: true;
    facebook?: true;
    microsoft?: true;
    franceconnect?: true;
  };

  /**
   * Enable or disable realm features.
   *
   * Features control which modules are loaded with the realm.
   */
  features?: Partial<RealmFeatures>;
}
