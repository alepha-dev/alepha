import { $module } from "alepha";
import { AlephaCacheDatabase } from "alepha/cache/database";
import { AlephaServerAuth } from "alepha/server/auth";
import { AlephaServerEtag } from "alepha/server/etag";

import { SessionAudits } from "./audits/SessionAudits.ts";
import { UserAudits } from "./audits/UserAudits.ts";
import { AdminAvatarController } from "./controllers/AdminAvatarController.ts";
import { AdminIdentityController } from "./controllers/AdminIdentityController.ts";
import { AdminSessionController } from "./controllers/AdminSessionController.ts";
import { AdminUserController } from "./controllers/AdminUserController.ts";
import { MyAccountController } from "./controllers/MyAccountController.ts";
import { MyAvatarController } from "./controllers/MyAvatarController.ts";
import { MyConnectionController } from "./controllers/MyConnectionController.ts";
import { MyIdentityController } from "./controllers/MyIdentityController.ts";
import { MyMfaController } from "./controllers/MyMfaController.ts";
import { MyPasskeyController } from "./controllers/MyPasskeyController.ts";
import { MyPasswordController } from "./controllers/MyPasswordController.ts";
import { MyProfileController } from "./controllers/MyProfileController.ts";
import { MySessionController } from "./controllers/MySessionController.ts";
import { RealmController } from "./controllers/RealmController.ts";
import { TestAccountController } from "./controllers/TestAccountController.ts";
import { UserController } from "./controllers/UserController.ts";
import { UserJobs } from "./jobs/UserJobs.ts";
import { UserNotifications } from "./notifications/UserNotifications.ts";
import { RealmProvider } from "./providers/RealmProvider.ts";
import { AvatarPermissions } from "./services/AvatarPermissions.ts";
import { CredentialService } from "./services/CredentialService.ts";
import { CurrentPasswordService } from "./services/CurrentPasswordService.ts";
import { IdentityRevocationService } from "./services/IdentityRevocationService.ts";
import { IdentityService } from "./services/IdentityService.ts";
import { MfaService } from "./services/MfaService.ts";
import { PasskeyService } from "./services/PasskeyService.ts";
import { RegistrationService } from "./services/RegistrationService.ts";
import { SessionCrudService } from "./services/SessionCrudService.ts";
import { SessionService } from "./services/SessionService.ts";
import { TestAccountService } from "./services/TestAccountService.ts";
import { TestAccountTicketCodec } from "./services/TestAccountTicketCodec.ts";
import { TotpService } from "./services/TotpService.ts";
import { UsernameSlugger } from "./services/UsernameSlugger.ts";
import { UserProfileMapper } from "./services/UserProfileMapper.ts";
import { UserService } from "./services/UserService.ts";
import { UserStorage } from "./storage/UserStorage.ts";

// ---------------------------------------------------------------------------------------------------------------------

export * from "./atoms/realmAuthSettingsAtom.ts";
export * from "./audits/SessionAudits.ts";
export * from "./audits/UserAudits.ts";
export * from "./controllers/AdminIdentityController.ts";
export * from "./controllers/AdminSessionController.ts";
export * from "./controllers/AdminUserController.ts";
export * from "./controllers/MyAccountController.ts";
export * from "./controllers/AdminAvatarController.ts";
export * from "./controllers/MyAvatarController.ts";
export * from "./controllers/MyConnectionController.ts";
export * from "./controllers/MyIdentityController.ts";
export * from "./controllers/MyMfaController.ts";
export * from "./controllers/MyPasskeyController.ts";
export * from "./controllers/MyPasswordController.ts";
export * from "./controllers/MyProfileController.ts";
export * from "./controllers/MySessionController.ts";
export * from "./controllers/RealmController.ts";
export * from "./controllers/TestAccountController.ts";
export * from "./controllers/UserController.ts";
export * from "./errors/PasskeyError.ts";
export * from "./entities/identities.ts";
export * from "./entities/sessions.ts";
export * from "./entities/users.ts";
export * from "./interfaces/AttemptBudget.ts";
export * from "./jobs/UserJobs.ts";
export * from "./notifications/UserNotifications.ts";
export * from "./primitives/$realm.ts";
export * from "./providers/RealmProvider.ts";
export * from "./schemas/completePasswordResetRequestSchema.ts";
export * from "./schemas/completeRegistrationRequestSchema.ts";
export * from "./schemas/createUserSchema.ts";
export * from "./schemas/deleteMyAccountBodySchema.ts";
export * from "./schemas/identityQuerySchema.ts";
export * from "./schemas/identityResourceSchema.ts";
export * from "./schemas/myConnectionSchema.ts";
export * from "./schemas/mySessionSchema.ts";
export * from "./schemas/credentialsIdentityDataSchema.ts";
export * from "./schemas/myIdentitySchema.ts";
export * from "./schemas/myMfaStatusSchema.ts";
export * from "./schemas/myProfileSchema.ts";
export * from "./schemas/myPasskeyListSchema.ts";
export * from "./schemas/myPasskeySchema.ts";
export * from "./schemas/passkeyIdentityDataSchema.ts";
export * from "./schemas/passkeyProofKindSchema.ts";
export * from "./schemas/passkeyProofSchema.ts";
export * from "./schemas/passwordResetIntentResponseSchema.ts";
export * from "./schemas/realmConfigSchema.ts";
export * from "./schemas/registrationIntentResponseSchema.ts";
export * from "./schemas/resetPasswordSchema.ts";
export * from "./schemas/revocableIdentityDataSchema.ts";
export * from "./schemas/sessionQuerySchema.ts";
export * from "./schemas/sessionResourceSchema.ts";
export * from "./schemas/signInMethodSchema.ts";
export * from "./schemas/testAccountSchema.ts";
export * from "./schemas/testAccountTicketSchema.ts";
export * from "./schemas/updateMyProfileBodySchema.ts";
export * from "./schemas/updateUserSchema.ts";
export * from "./schemas/userQuerySchema.ts";
export * from "./schemas/userResourceSchema.ts";
export * from "./schemas/userStatsQuerySchema.ts";
export * from "./schemas/userStatsSchema.ts";
export * from "./services/CodeSignInService.ts";
export * from "./services/CredentialService.ts";
export * from "./services/CurrentPasswordService.ts";
export * from "./services/IdentityRevocationService.ts";
export * from "./services/IdentityService.ts";
export * from "./services/MfaService.ts";
export * from "./services/PasskeyService.ts";
export * from "./services/RegistrationService.ts";
export * from "./services/SessionCrudService.ts";
export * from "./services/SessionService.ts";
export * from "./services/UsernameSlugger.ts";
export * from "./services/UserProfileMapper.ts";
export * from "./services/TestAccountService.ts";
export * from "./services/TestAccountTicketCodec.ts";
export * from "./services/TotpService.ts";
export * from "./services/UserService.ts";
export * from "./storage/UserStorage.ts";

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Complete user management with support for separate user realms.
 *
 * **Features:**
 * - User registration, login, and profile management
 * - Password reset workflows
 * - Email verification
 * - Session management with multiple devices
 * - Identity management (social logins, SSO)
 * - Multi-realm user separation
 * - Credential management
 * - Entities: `users`, `identities`, `sessions`
 *
 * @module alepha.api.users
 */
export const AlephaApiUsers = $module({
  name: "alepha.api.users",
  /**
   * ⚠️ **Declared, though injecting `DatabaseCacheProvider` already registers
   * it.** Alepha registers a service's own module on first injection, so this
   * module has always pulled `alepha.cache.database` in as a side effect of
   * one field initializer deep in a service. Since #Q2151 that incidental
   * registration decides the Cloudflare cache backend for the whole app -
   * `CloudflareCacheProvider` picks the database cache exactly when the
   * container has one - and a dependency that load-bearing must not rest on
   * a line somebody could tidy away.
   */
  /**
   * `AlephaServerAuth` for the same reason, and one more: only
   * `RealmController` injects its `ServerAuthProvider`, and that controller
   * is pure, so created on its first request. Left to that injection the
   * module would arrive after start, its provider missing the `configure`
   * hook it holds (#Q3485). `AlephaServerEtag` too: only the `$etag` of that
   * same controller asks for it, and the realm config answered 500 in an app
   * that nothing else brought it to.
   */
  imports: [AlephaCacheDatabase, AlephaServerAuth, AlephaServerEtag],
  services: [
    RealmProvider,
    SessionService,
    SessionCrudService,
    CredentialService,
    CurrentPasswordService,
    RegistrationService,
    MfaService,
    PasskeyService,
    TotpService,
    UserService,
    UsernameSlugger,
    UserProfileMapper,
    IdentityService,
    IdentityRevocationService,
    UserController,
    AdminUserController,
    AdminSessionController,
    MyMfaController,
    MyPasskeyController,
    MyPasswordController,
    MySessionController,
    MyProfileController,
    MyIdentityController,
    MyAccountController,
    MyConnectionController,
    AdminIdentityController,
    RealmController,
  ],
  variants: [
    UserJobs,
    UserNotifications,
    UserAudits,
    SessionAudits,
    UserStorage,
    // Registered by `$realm({ features: { avatars: true } })` only, see the
    // class for why the avatar endpoints are not on `MyProfileController`.
    MyAvatarController,
    // Same gate, same reason: a realm that switched avatars off must not grow
    // admin endpoints for them either.
    AdminAvatarController,
    AvatarPermissions,
    // Registered by `$realm({ features: { testAccounts: true } })` only.
    TestAccountController,
    TestAccountService,
    TestAccountTicketCodec,
  ],
});

// ---------------------------------------------------------------------------------------------------------------------

declare module "alepha" {
  interface Hooks {
    /**
     * Emitted by {@link MyAccountController} immediately before an account is
     * deleted, and awaited, nothing is removed until every handler resolves.
     *
     * **Throwing aborts the deletion**, and the thrown error reaches the
     * caller unwrapped, so an application can refuse with its own message and
     * status: `throw new ConflictError("You still own 3 projects")`.
     *
     * This is the seam for data the framework cannot see. `api/users` owns
     * users, identities and sessions; it does not know that an account also
     * owns a project, or that rows it authored inside *other people's* data
     * cascade away with it. An application with foreign keys to `users.id`
     * should subscribe here to clean up or refuse, otherwise it is trusting
     * its own cascade rules, silently.
     */
    "user:delete:before": {
      realm?: string;
      userId: string;
    };
  }
}
