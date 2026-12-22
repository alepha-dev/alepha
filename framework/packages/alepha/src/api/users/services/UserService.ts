import { $inject, Alepha, z } from "alepha";
import { FileService } from "alepha/api/files";
import {
  type VerificationController,
  VerificationService,
  VerificationThrottledError,
} from "alepha/api/verifications";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import type { Page, SQL } from "alepha/orm";
import { CryptoProvider } from "alepha/security";
import { BadRequestError, ConflictError } from "alepha/server";
import { $client } from "alepha/server/links";

import { UserAudits } from "../audits/UserAudits.ts";
import type { UserEntity } from "../entities/users.ts";
import { UserNotifications } from "../notifications/UserNotifications.ts";
import { RealmProvider } from "../providers/RealmProvider.ts";
import type { CreateUser } from "../schemas/createUserSchema.ts";
import type { CredentialsIdentityData } from "../schemas/credentialsIdentityDataSchema.ts";
import type { UpdateUser } from "../schemas/updateUserSchema.ts";
import type { UserQuery } from "../schemas/userQuerySchema.ts";
import type { UserStatsQuery } from "../schemas/userStatsQuerySchema.ts";
import type { UserStats } from "../schemas/userStatsSchema.ts";
import { UserStorage } from "../storage/UserStorage.ts";
import { CredentialService } from "./CredentialService.ts";
import { IdentityRevocationService } from "./IdentityRevocationService.ts";

export class UserService {
  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();
  // Validation (`validateVerificationCode`) goes through the public controller;
  // code *creation* uses the service directly so the raw token is never exposed
  // over HTTP (the controller no longer has a token-returning request action).
  protected readonly verificationController = $client<VerificationController>();
  protected readonly verificationService = $inject(VerificationService);
  protected readonly realmProvider = $inject(RealmProvider);
  protected readonly cryptoProvider = $inject(CryptoProvider);
  protected readonly credentialService = $inject(CredentialService);
  protected readonly identityRevocation = $inject(IdentityRevocationService);
  protected readonly dateTime = $inject(DateTimeProvider);

  protected userAudits(realmName?: string) {
    // Registered by every `$realm` whatever its features say; a realm
    // registered straight through `RealmProvider` (tests) may not have it.
    if (this.alepha.has(UserAudits)) {
      return this.alepha.inject(UserAudits);
    }
    return undefined;
  }

  protected userNotifications(realmName?: string) {
    const realm = this.realmProvider.getRealm(realmName);
    if (realm.features.notifications) {
      return this.alepha.inject(UserNotifications);
    }
    return undefined;
  }

  public users(userRealmName?: string) {
    return this.realmProvider.userRepository(userRealmName);
  }

  /**
   * Request email verification for a user.
   * @param email - The email address to verify.
   * @param userRealmName - Optional realm name.
   * @param method - The verification method: "code" (default) or "link";
   * the link base URL comes from the realm's `verifyEmailUrl` setting.
   */
  public async requestEmailVerification(
    email: string,
    userRealmName?: string,
    method: "code" | "link" = "code",
  ): Promise<boolean> {
    this.log.trace("Requesting email verification", {
      email,
      userRealmName,
      method,
    });

    const user = await this.users(userRealmName).findOne({
      where: {
        realm: { eq: this.realmProvider.getRealm(userRealmName).name },
        email: { eq: email },
      },
    });

    if (!user) {
      this.log.debug("Email verification requested for non-existent user", {
        email,
      });
      return true;
    }

    if (user.emailVerified) {
      this.log.debug("Email verification requested for already verified user", {
        email,
        userId: user.id,
      });
      return true;
    }

    try {
      const verification = await this.verificationService.createVerification({
        type: method,
        target: email,
      });

      if (method === "link") {
        // Build verification URL from realm settings (server-controlled, not user input)
        const realm = this.realmProvider.getRealm(userRealmName);
        const realmSettings = await realm.getSettings();
        const baseUrl = realmSettings.verifyEmailUrl ?? "/verify-email";
        const url = new URL(baseUrl, "http://localhost");
        url.searchParams.set("email", email);
        url.searchParams.set("token", verification.token);
        const fullVerifyUrl = realmSettings.verifyEmailUrl
          ? `${baseUrl}${url.search}`
          : url.pathname + url.search;

        // `inline` so a failed send is terminal rather than re-sent, past
        // its own expiry, on a later sweep tick. The caller-facing half of
        // the flag is absorbed by the catch below, on purpose: this path is
        // reachable for an address the caller may not own.
        await this.userNotifications(userRealmName)?.emailVerificationLink.push(
          {
            contact: email,
            variables: {
              email,
              verifyUrl: fullVerifyUrl,
              expiresInMinutes: Math.floor(verification.codeExpiration / 60),
            },
            inline: true,
          },
        );

        this.log.debug("Email verification link sent", {
          email,
          userId: user.id,
        });
      } else {
        // Same reasoning as the link path above.
        await this.userNotifications(userRealmName)?.emailVerification.push({
          contact: email,
          variables: {
            email,
            code: verification.token,
            expiresInMinutes: Math.floor(verification.codeExpiration / 60),
          },
          inline: true,
        });

        this.log.debug("Email verification code sent", {
          email,
          userId: user.id,
        });
      }
    } catch (error) {
      // Silent fail for security
      this.log.warn("Failed to send email verification", { email, error });
    }

    return true;
  }

  /**
   * Verify a user's email using a valid verification token.
   * Supports both code (6-digit) and link (UUID) verification tokens.
   */
  public async verifyEmail(
    email: string,
    token: string,
    userRealmName?: string,
  ): Promise<void> {
    this.log.trace("Verifying email", { email, userRealmName });

    // Detect verification type based on token format: links are UUIDs,
    // codes are digit strings (`code.codeLength` of `alepha/api/verifications`).
    const isLink =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        token,
      );
    const type = isLink ? "link" : "code";

    const result = await this.verificationController
      .validateVerificationCode({
        params: { type },
        body: { target: email, token },
      })
      .catch((error) => {
        if (error instanceof VerificationThrottledError) throw error;
        this.log.warn("Invalid email verification token", { email, type });
        throw new BadRequestError("Invalid or expired verification token");
      });

    if (result.alreadyVerified) {
      this.log.warn("Email verification token already used", { email });
      throw new BadRequestError("Invalid or expired verification token");
    }

    const user = await this.users(userRealmName).getOne({
      where: {
        realm: { eq: this.realmProvider.getRealm(userRealmName).name },
        email: { eq: email },
      },
    });

    await this.users(userRealmName).updateById(user.id, {
      emailVerified: true,
    });

    this.log.info("Email verified", { email, userId: user.id, type });

    const realm = this.realmProvider.getRealm(userRealmName);

    await this.userAudits(userRealmName)?.user.log("update", {
      resourceType: "user",
      userId: user.id,
      userEmail: email,
      userRealm: realm.name,
      resourceId: user.id,
      description: "Email verified",
      metadata: { email, verificationType: type },
    });
  }

  /**
   * Check if an email is verified.
   */
  public async isEmailVerified(
    email: string,
    userRealmName?: string,
  ): Promise<boolean> {
    this.log.trace("Checking if email is verified", { email, userRealmName });

    const user = await this.users(userRealmName).findOne({
      where: {
        realm: { eq: this.realmProvider.getRealm(userRealmName).name },
        email: { eq: email },
      },
    });

    return user?.emailVerified ?? false;
  }

  /**
   * Find users with pagination and filtering.
   */
  public async findUsers(
    q: UserQuery = {},
    userRealmName?: string,
  ): Promise<Page<UserEntity>> {
    this.log.trace("Finding users", { query: q, userRealmName });
    q.sort ??= "-createdAt,-id";

    const where = this.users(userRealmName).createQueryWhere();

    // Never list across realms, whatever the other filters say.
    where.realm = { eq: this.realmProvider.getRealm(userRealmName).name };

    if (q.search) {
      const pattern = `%${q.search}%`;
      where.or = [
        { email: { ilike: pattern } },
        { username: { ilike: pattern } },
        { firstName: { ilike: pattern } },
        { lastName: { ilike: pattern } },
      ];
    }

    if (q.email) {
      where.email = { like: q.email };
    }

    // Guarded on length, and not merely as an optimisation: `inArray` throws
    // on an empty array, and a caller with nothing to resolve means "no
    // filter", not "match nothing".
    if (q.emails?.length) {
      where.email = { inArray: q.emails };
    }

    if (q.enabled !== undefined) {
      where.enabled = { eq: q.enabled };
    }

    if (q.emailVerified !== undefined) {
      where.emailVerified = { eq: q.emailVerified };
    }

    if (q.roles) {
      where.roles = { arrayContains: q.roles };
    }

    if (q.activeWithinHours) {
      where.id = {
        inArray: this.activeUserIds(q.activeWithinHours, userRealmName),
      };
    }

    const result = await this.users(userRealmName).paginate(
      q,
      { where },
      { count: true },
    );

    this.log.debug("Users found", {
      count: result.content.length,
      total: result.page.totalElements,
    });

    return result;
  }

  /**
   * The ids of the users with a session signed in or refreshed within the
   * last `hours`, as a subquery on the sessions table.
   *
   * One helper for the two callers that must agree: `findUsers`'
   * `activeWithinHours` and `getUserStats().connected`. Both apply it to the
   * users table already narrowed to the realm, which is what scopes it:
   * sessions carry no realm, and the default realms share one sessions
   * table, so a count over sessions alone would count every realm.
   *
   * `lastUsedAt` is written at sign-in and on each token refresh, not per
   * request, so this lags by up to the access token's lifetime and does not
   * see API-key callers, which have no session.
   */
  public activeUserIds(hours: number, userRealmName?: string): SQL {
    const since = new Date(
      this.dateTime.nowMillis() - hours * 3_600_000,
    ).toISOString();
    return this.realmProvider
      .sessionRepository(userRealmName)
      .subquery({ lastUsedAt: { gte: since } }, "userId");
  }

  /**
   * The numbers the admin dashboard's Users and Connected tiles show, for
   * one realm.
   *
   * Sign-up windows are whole UTC days, `windowDays` long and ending with
   * today, so a tile matches the list it opens, which filters by day.
   */
  public async getUserStats(
    q: UserStatsQuery = {},
    userRealmName?: string,
  ): Promise<UserStats> {
    const windowDays = q.windowDays ?? 7;
    const connectedHours = q.connectedHours ?? 24;
    const users = this.users(userRealmName);
    const realm = this.realmProvider.getRealm(userRealmName).name;

    const DAY = 86_400_000;
    // Epoch days are UTC days: the next UTC midnight closes the window.
    const end = Math.floor(this.dateTime.nowMillis() / DAY) * DAY + DAY;
    const from = end - windowDays * DAY;
    const previousFrom = from - windowDays * DAY;
    const iso = (millis: number) => new Date(millis).toISOString();

    const [total, current, previous, connected] = await Promise.all([
      users.count({ realm: { eq: realm } }),
      users.count({
        realm: { eq: realm },
        createdAt: { gte: iso(from), lt: iso(end) },
      }),
      users.count({
        realm: { eq: realm },
        createdAt: { gte: iso(previousFrom), lt: iso(from) },
      }),
      users.count({
        realm: { eq: realm },
        id: { inArray: this.activeUserIds(connectedHours, userRealmName) },
      }),
    ]);

    return {
      total,
      signups: { current, previous, from: iso(from), to: iso(end) },
      connected,
      windowDays,
      connectedHours,
    };
  }

  /**
   * Get a user by ID.
   */
  public async getUserById(
    id: string,
    userRealmName?: string,
  ): Promise<UserEntity> {
    this.log.trace("Getting user by ID", { id, userRealmName });
    // Scoped to the realm: the users table is shared between realms, and a
    // bare getById let a realm admin read, update or delete any account by id.
    const realm = this.realmProvider.getRealm(userRealmName);
    return await this.users(userRealmName).getOne({
      where: { id: { eq: id }, realm: { eq: realm.name } },
    });
  }

  /**
   * Create a new user, with a password when `options.password` is given.
   *
   * The password is checked against the realm's `passwordPolicy` BEFORE the
   * user row is written, so a refused password leaves nothing behind. Doing
   * it as two calls, `createUser` then `setPassword`, is not atomic: when the
   * policy refused the second, the account already existed with no
   * credential, and a bootstrap written as "create if missing, skip if it
   * exists" then skipped that passwordless row forever.
   *
   * Only the service takes it. The HTTP create action's body is
   * `createUserSchema`, which has no password field: creating an account and
   * setting its password stay two acts in the admin console.
   */
  public async createUser(
    data: CreateUser,
    userRealmName?: string,
    options: { password?: string } = {},
  ): Promise<UserEntity> {
    this.log.trace("Creating user", {
      username: data.username,
      email: data.email,
      userRealmName,
    });

    const realm = this.realmProvider.getRealm(userRealmName);
    const realmSettings = await realm.getSettings();

    // Before any write: the same check `setPassword` makes, one call earlier.
    if (options.password !== undefined && realmSettings.passwordPolicy) {
      this.credentialService.validatePasswordPolicy(
        options.password,
        realmSettings.passwordPolicy,
      );
    }

    // Check for existing user based on provided unique fields (scoped to realm)
    if (data.username) {
      const existingUser = await this.users(userRealmName).findOne({
        where: {
          realm: realm.name,
          username: { eqInsensitive: data.username },
        },
      });

      if (existingUser) {
        this.log.debug("Username already taken", { username: data.username });
        throw new BadRequestError("User with this username already exists");
      }
    }

    if (data.email) {
      const existingUser = await this.users(userRealmName).findOne({
        where: { realm: realm.name, email: { eq: data.email } },
      });

      if (existingUser) {
        this.log.debug("Email already taken", { email: data.email });
        throw new BadRequestError("User with this email already exists");
      }
    }

    if (data.phoneNumber) {
      const existingUser = await this.users(userRealmName).findOne({
        where: { realm: realm.name, phoneNumber: { eq: data.phoneNumber } },
      });

      if (existingUser) {
        this.log.debug("Phone number already taken", {
          phoneNumber: data.phoneNumber,
        });
        throw new BadRequestError("User with this phone number already exists");
      }
    }

    const user = await this.users(userRealmName).create({
      ...data,
      roles: data.roles ?? realmSettings.defaultRoles,
      realm: realm.name,
    });

    this.log.info("User created", {
      userId: user.id,
      username: user.username,
      email: user.email,
    });

    await this.userAudits(userRealmName)?.user.log("create", {
      resourceType: "user",
      userRealm: realm.name,
      resourceId: user.id,
      description: "User created",
      metadata: {
        username: user.username,
        email: user.email,
        roles: user.roles,
      },
    });

    if (options.password !== undefined) {
      await this.setPassword(user.id, options.password, userRealmName);
    }

    return user;
  }

  /**
   * Update an existing user.
   */
  public async updateUser(
    id: string,
    data: UpdateUser,
    userRealmName?: string,
  ): Promise<UserEntity> {
    this.log.trace("Updating user", { id, userRealmName });
    const before = await this.getUserById(id, userRealmName);
    const realm = this.realmProvider.getRealm(userRealmName);
    const users = this.users(userRealmName);

    // Conflict checks, surface a friendly 409 instead of letting the
    // unique constraint blow up the SQL driver with a generic error.
    if (
      data.username !== undefined &&
      data.username !== null &&
      data.username !== before.username
    ) {
      const existing = await users.findOne({
        where: {
          realm: realm.name,
          username: { eqInsensitive: data.username },
        },
      });
      if (existing && existing.id !== id) {
        throw new ConflictError("User with this username already exists");
      }
    }
    if (
      data.email !== undefined &&
      data.email !== null &&
      data.email !== before.email
    ) {
      const existing = await users.findOne({
        where: { realm: realm.name, email: { eq: data.email } },
      });
      if (existing && existing.id !== id) {
        throw new ConflictError("User with this email already exists");
      }
      // Changing the email invalidates the verified flag, never trust
      // the client-passed value when email changes.
      data.emailVerified = false;
    }

    const user = await users.updateById(id, data);
    this.log.debug("User updated", { userId: id });

    // Build changes object showing what was updated
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const key of Object.keys(data) as (keyof UpdateUser)[]) {
      if (data[key] !== undefined && before[key] !== data[key]) {
        changes[key] = { from: before[key], to: data[key] };
      }
    }

    // Detect role changes for special handling
    const isRoleChange =
      data.roles !== undefined &&
      JSON.stringify(before.roles) !== JSON.stringify(data.roles);

    await this.userAudits(userRealmName)?.user.log(
      isRoleChange ? "role_change" : "update",
      {
        resourceType: "user",
        userRealm: realm.name,
        resourceId: user.id,
        description: isRoleChange
          ? "User roles changed"
          : `User updated: ${Object.keys(changes).join(", ")}`,
        metadata: { changes },
      },
    );

    return user;
  }

  /**
   * Set (or reset) a user's password. Upserts a "credentials" identity
   * with the new hash. Used by admin password-set flows; does NOT
   * verify any old password or token, the caller is responsible for
   * authorization.
   *
   * `mustChangePassword` marks the new password as temporary: the user is
   * asked to replace it at their next sign-in. It defaults to `false`, so a
   * password the user sets themselves always clears an earlier mark.
   */
  public async setPassword(
    id: string,
    newPassword: string,
    userRealmName?: string,
    options: { mustChangePassword?: boolean } = {},
  ): Promise<void> {
    this.log.trace("Setting password", { id, userRealmName });
    const user = await this.getUserById(id, userRealmName);

    const realm = this.realmProvider.getRealm(userRealmName);
    const settings = await realm.getSettings();
    if (settings.passwordPolicy) {
      // The same check registration and password reset apply; this path
      // used to verify `minLength` alone, so a password change could
      // downgrade a policy-compliant password.
      this.credentialService.validatePasswordPolicy(
        newPassword,
        settings.passwordPolicy,
      );
    }

    const hash = await this.cryptoProvider.hashPassword(newPassword);
    const identities = this.realmProvider.identityRepository(userRealmName);
    const existing = await identities.findOne({
      where: { userId: { eq: id }, provider: { eq: "credentials" } },
    });

    const providerData: CredentialsIdentityData = {
      ...(existing?.providerData as CredentialsIdentityData | undefined),
      mustChangePassword: options.mustChangePassword === true,
    };

    if (existing) {
      await identities.updateById(existing.id, {
        password: hash,
        providerData,
      });
    } else {
      await identities.create({
        userId: id,
        provider: "credentials",
        password: hash,
        providerData,
      });
    }

    await this.userAudits(userRealmName)?.user.log("password_change", {
      resourceType: "user",
      userId: id,
      userEmail: user.email ?? undefined,
      userRealm: realm.name,
      resourceId: id,
      severity: "warning",
      description: options.mustChangePassword
        ? "Temporary password set, to be changed at next sign-in"
        : "Password set",
    });
  }

  /**
   * Sign a user out: delete their sessions, all of them or all but `except`
   * (the session the caller is standing on). Returns how many went.
   *
   * What every change of password ends with, so that a session opened with
   * the old one, or by whoever made the change necessary, stops at its next
   * refresh.
   */
  public async revokeSessions(
    id: string,
    userRealmName?: string,
    options: { except?: string } = {},
  ): Promise<number> {
    const sessions = this.realmProvider.sessionRepository(userRealmName);
    const rows = await sessions.findMany({
      where: { userId: { eq: id } },
      columns: ["id"],
    });
    // Compared here, not in SQL: `except` comes from the caller's token.
    const ids = rows
      .map((row) => row.id)
      .filter((sessionId) => sessionId !== options.except);
    if (ids.length === 0) {
      return 0;
    }
    await sessions.deleteMany({ id: { inArray: ids } });
    return ids.length;
  }

  /**
   * Delete a user by ID.
   *
   * The file of their profile picture goes too. The files they added
   * elsewhere stay, since they are content somebody else may rely on, and
   * lose their name.
   */
  public async deleteUser(id: string, userRealmName?: string): Promise<void> {
    this.log.trace("Deleting user", { id, userRealmName });
    const user = await this.getUserById(id, userRealmName);

    /*
      The application's veto, and it belongs HERE rather than in a controller.
      `MyAccountController` used to emit it on its way in, so an admin
      deleting the same account through `AdminUserController` skipped it
      entirely: the app's cleanup never ran and its refusal never applied,
      even though the row and its cascades are identical either way.

      An application's `ConflictError("You still own 3 projects")` reaches the
      caller intact, with its own status and its own message.

      That used to depend on this emit staying off the `{ log: true }` path,
      which wrapped a handler's error in `AlephaError("Failed during '…' hook
      for service: X")` and buried the only sentence the person needed to read
      behind a framework-internal one. `EventManager` no longer wraps on
      either path, so the guarantee is the engine's rather than this call
      site's.

      Nothing is deleted before this resolves.
    */
    await this.alepha.events.emit("user:delete:before", {
      realm: userRealmName ?? user.realm,
      userId: id,
    });

    // Read before they go: a provider that asks for it is told once the
    // account is gone.
    const identities = await this.realmProvider
      .identityRepository(userRealmName)
      .findMany({ where: { userId: { eq: id } } });

    // Clean up related sessions and identities before deleting the user
    await this.realmProvider
      .sessionRepository(userRealmName)
      .deleteMany({ userId: { eq: id } });
    await this.realmProvider
      .identityRepository(userRealmName)
      .deleteMany({ userId: { eq: id } });

    // Before the row goes, so that a failure here can be tried again.
    if (this.alepha.has(FileService)) {
      await this.alepha.inject(FileService).forgetCreatorName(id);
    }

    await this.users(userRealmName).deleteById(id);
    this.log.info("User deleted", { userId: id });

    await this.identityRevocation.revoke(
      identities,
      userRealmName ?? user.realm,
    );

    const realm = this.realmProvider.getRealm(userRealmName);

    await this.userAudits(userRealmName)?.user.log("delete", {
      resourceType: "user",
      userRealm: realm.name,
      resourceId: id,
      severity: "warning",
      description: "User deleted",
      metadata: {
        username: user.username,
        email: user.email,
      },
    });

    await this.deletePicture(user, userRealmName);
  }

  /**
   * Deletes the file a deleted account's picture pointed at, unless another
   * account's picture still points at it: `users.picture` is a plain column,
   * and a file id in it is not proof the file was this account's alone.
   *
   * The file is in the `avatars` storage when the account uploaded it, and in
   * the default one, under the account's own name, when it was copied from an
   * OAuth provider at sign-in. A file of the default storage somebody else
   * added is never deleted.
   *
   * After the account's row, never before: a deletion refused by the database
   * must not leave an account without its picture. A failure is logged and
   * not thrown, since the account is already gone.
   */
  protected async deletePicture(
    user: UserEntity,
    userRealmName?: string,
  ): Promise<void> {
    const picture = user.picture;
    // A URL has no file to delete.
    if (!picture || !z.uuid().safeParse(picture).success) {
      return;
    }
    if (!this.alepha.has(FileService)) {
      return;
    }
    try {
      const shared = await this.users(userRealmName).findOne({
        where: { picture: { eq: picture } },
      });
      if (shared) {
        return;
      }
      const files = this.alepha.inject(FileService);
      if (this.alepha.has(UserStorage)) {
        await files.deleteFiles([picture], {
          bucket: this.alepha.inject(UserStorage).avatars.name,
        });
      }
      await files.deleteFiles([picture], {
        bucket: files.storage().name,
        creator: user.id,
      });
    } catch (error) {
      this.log.warn("Failed to delete the picture of a deleted user", error);
    }
  }
}
