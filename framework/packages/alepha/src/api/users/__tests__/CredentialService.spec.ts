import { Alepha, AlephaError } from "alepha";
import { AlephaApiVerification } from "alepha/api/verifications";
import { MemoryCaptchaProvider } from "alepha/captcha";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail, MemoryEmailProvider } from "alepha/email";
import { AlephaOrmTestPostgres } from "alepha/orm";
import { AlephaSecurity, CryptoProvider } from "alepha/security";
import { BadRequestError } from "alepha/server";
import { describe, it } from "vitest";

import {
  AlephaApiUsers,
  CredentialService,
  RealmProvider,
  SessionService,
  UserNotifications,
  UserService,
} from "../index.ts";

const setup = async () => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error" },
  });

  alepha.with(AlephaOrmTestPostgres);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiVerification);
  alepha.with(AlephaApiUsers);
  alepha.with(UserNotifications);

  await alepha.start();

  // Enable notifications for the default realm
  const realmProvider = alepha.inject(RealmProvider);
  realmProvider.register("users", {
    features: {
      notifications: true,
    },
    settings: {
      resetPasswordAllowed: true,
    },
  });

  const emailProvider = alepha.inject(MemoryEmailProvider);
  emailProvider.records = [];

  return {
    alepha,
    credentialService: alepha.inject(CredentialService),
    userService: alepha.inject(UserService),
    sessionService: alepha.inject(SessionService),
    cryptoProvider: alepha.inject(CryptoProvider),
    dateTimeProvider: alepha.inject(DateTimeProvider),
    captcha: alepha.inject(MemoryCaptchaProvider),
    emailProvider,
  };
};

// Helper to extract code from email
const extractCode = (emailBody: string): string => {
  const match = emailBody.match(/(\d{6})/);
  if (!match) throw new AlephaError("Code not found in email");
  return match[1];
};

// Helper to create a user with credentials
const createUserWithCredentials = async (
  userService: UserService,
  credentialService: CredentialService,
  cryptoProvider: CryptoProvider,
  email: string,
  password: string,
) => {
  const user = await userService.users().create({
    email,
    username: email.split("@")[0],
    roles: ["user"],
  });

  const hashedPassword = await cryptoProvider.hashPassword(password);

  await credentialService.identities().create({
    userId: user.id,
    provider: "credentials",
    password: hashedPassword,
  });

  return user;
};

describe("alepha/api/users - CredentialService", () => {
  describe("Phase 1: createPasswordResetIntent", () => {
    it("should create a password reset intent for existing user", async ({
      expect,
    }) => {
      const { credentialService, userService, cryptoProvider, emailProvider } =
        await setup();

      await createUserWithCredentials(
        userService,
        credentialService,
        cryptoProvider,
        "reset@example.com",
        "OldPassword123!",
      );

      const result =
        await credentialService.createPasswordResetIntent("reset@example.com");

      expect(result.intentId).toBeDefined();
      expect(result.expiresAt).toBeDefined();

      // Verify email was sent
      await expect.poll(() => emailProvider.records.length).toBe(1);
      expect(emailProvider.records[0].to).toBe("reset@example.com");
      expect(emailProvider.records[0].subject).toBe("Reset your password");
    });

    it("should return fake intent for non-existent email (security)", async ({
      expect,
    }) => {
      const { credentialService, emailProvider } = await setup();

      // Should still return a response (security - don't reveal if email exists)
      const result = await credentialService.createPasswordResetIntent(
        "nonexistent@example.com",
      );

      expect(result.intentId).toBeDefined();
      expect(result.expiresAt).toBeDefined();

      // No email should be sent
      expect(emailProvider.records.length).toBe(0);
    });

    it("should send the code to an account with no password, and completing it sets its first password", async ({
      expect,
    }) => {
      const { credentialService, userService, sessionService, emailProvider } =
        await setup();

      // An account that signs in with a provider only: no credentials identity.
      await userService.users().create({
        email: "oauth@example.com",
        username: "oauthuser",
        roles: ["user"],
      });

      const intent =
        await credentialService.createPasswordResetIntent("oauth@example.com");

      await expect.poll(() => emailProvider.records.length).toBe(1);
      const code = extractCode(emailProvider.records[0].body);

      await credentialService.completePasswordReset({
        intentId: intent.intentId,
        code,
        newPassword: "FirstPassword123!",
      });

      const user = await sessionService.login(
        "credentials",
        "oauth@example.com",
        "FirstPassword123!",
      );
      expect(user?.email).toBe("oauth@example.com");

      const identities = await credentialService.identities().findMany({
        where: { provider: { eq: "credentials" } },
      });
      expect(identities).toHaveLength(1);
    });

    it("should remove a provider sign-in from an unverified account when a reset sets its first password", async ({
      expect,
    }) => {
      const { credentialService, userService, emailProvider } = await setup();

      // Opened through a provider that vouched for an address it never
      // checked: possibly not the owner's.
      const user = await userService.users().create({
        email: "squat@example.com",
        username: "squat",
        roles: ["user"],
        emailVerified: false,
      });
      await credentialService.identities().create({
        userId: user.id,
        provider: "google",
        providerUserId: "google-squatter",
      });

      const intent =
        await credentialService.createPasswordResetIntent("squat@example.com");
      await expect.poll(() => emailProvider.records.length).toBe(1);
      await credentialService.completePasswordReset({
        intentId: intent.intentId,
        code: extractCode(emailProvider.records[0].body),
        newPassword: "OwnerPassword123!",
      });

      const left = await credentialService.identities().findMany({
        where: { userId: { eq: user.id } },
      });
      expect(left.map((it) => it.provider)).toEqual(["credentials"]);
    });

    it("should keep a provider sign-in on a verified account when a reset sets its first password", async ({
      expect,
    }) => {
      const { credentialService, userService, emailProvider } = await setup();

      const user = await userService.users().create({
        email: "verified@example.com",
        username: "verified",
        roles: ["user"],
        emailVerified: true,
      });
      await credentialService.identities().create({
        userId: user.id,
        provider: "google",
        providerUserId: "google-owner",
      });

      const intent = await credentialService.createPasswordResetIntent(
        "verified@example.com",
      );
      await expect.poll(() => emailProvider.records.length).toBe(1);
      await credentialService.completePasswordReset({
        intentId: intent.intentId,
        code: extractCode(emailProvider.records[0].body),
        newPassword: "OwnerPassword123!",
      });

      const left = await credentialService.identities().findMany({
        where: { userId: { eq: user.id } },
      });
      expect(left.map((it) => it.provider).sort()).toEqual([
        "credentials",
        "google",
      ]);
    });

    it("should update, not duplicate, a password set between the request and its completion", async ({
      expect,
    }) => {
      const { credentialService, userService, sessionService, emailProvider } =
        await setup();

      const user = await userService.users().create({
        email: "late@example.com",
        username: "late",
        roles: ["user"],
      });
      const intent =
        await credentialService.createPasswordResetIntent("late@example.com");
      await expect.poll(() => emailProvider.records.length).toBe(1);

      // A password is set meanwhile (by an admin, say).
      await userService.setPassword(user.id, "AdminSet123!");

      await credentialService.completePasswordReset({
        intentId: intent.intentId,
        code: extractCode(emailProvider.records[0].body),
        newPassword: "OwnerPassword123!",
      });

      const rows = await credentialService.identities().findMany({
        where: {
          userId: { eq: user.id },
          provider: { eq: "credentials" },
        },
      });
      expect(rows).toHaveLength(1);
      expect(
        (
          await sessionService.login(
            "credentials",
            "late@example.com",
            "OwnerPassword123!",
          )
        )?.email,
      ).toBe("late@example.com");
    });

    it("should set correct expiration time (10 minutes)", async ({
      expect,
    }) => {
      const {
        credentialService,
        userService,
        cryptoProvider,
        dateTimeProvider,
      } = await setup();

      await createUserWithCredentials(
        userService,
        credentialService,
        cryptoProvider,
        "expiry@example.com",
        "Password123!",
      );

      const before = dateTimeProvider.now();

      const result =
        await credentialService.createPasswordResetIntent("expiry@example.com");

      const expiresAt = dateTimeProvider.of(result.expiresAt);
      const expectedExpiry = before.add(10, "minutes");

      // Should expire approximately 10 minutes from now
      expect(Math.abs(expiresAt.diff(expectedExpiry, "seconds"))).toBeLessThan(
        5,
      );
    });
  });

  describe("Phase 2: completePasswordReset", () => {
    it("should complete password reset with valid code", async ({ expect }) => {
      const {
        credentialService,
        userService,
        sessionService,
        cryptoProvider,
        emailProvider,
      } = await setup();

      await createUserWithCredentials(
        userService,
        credentialService,
        cryptoProvider,
        "complete@example.com",
        "OldPassword123!",
      );

      // Phase 1: Create intent
      const intent = await credentialService.createPasswordResetIntent(
        "complete@example.com",
      );

      // Extract code from email
      await expect.poll(() => emailProvider.records.length).toBe(1);
      const code = extractCode(emailProvider.records[0].body);

      // Phase 2: Complete password reset
      await credentialService.completePasswordReset({
        intentId: intent.intentId,
        code,
        newPassword: "NewPassword456!",
      });

      // Verify new password works
      const loggedInUser = await sessionService.login(
        "credentials",
        "complete@example.com",
        "NewPassword456!",
      );

      expect(loggedInUser?.email).toBe("complete@example.com");
    });

    it("should reject expired intent (410 Gone)", async ({ expect }) => {
      const {
        credentialService,
        userService,
        cryptoProvider,
        dateTimeProvider,
        emailProvider,
      } = await setup();

      await createUserWithCredentials(
        userService,
        credentialService,
        cryptoProvider,
        "expired@example.com",
        "OldPassword123!",
      );

      // Create intent
      const intent = await credentialService.createPasswordResetIntent(
        "expired@example.com",
      );

      // Extract code
      await expect.poll(() => emailProvider.records.length).toBe(1);
      const code = extractCode(emailProvider.records[0].body);

      // Travel forward 11 minutes (intent expires at 10)
      await dateTimeProvider.travel(11, "minutes");

      // Attempt to complete
      await expect(
        credentialService.completePasswordReset({
          intentId: intent.intentId,
          code,
          newPassword: "NewPassword456!",
        }),
      ).rejects.toMatchObject({ status: 410 });
    });

    it("should reject invalid intent ID", async ({ expect }) => {
      const { credentialService } = await setup();

      await expect(
        credentialService.completePasswordReset({
          intentId: "550e8400-e29b-41d4-a716-446655440000",
          code: "123456",
          newPassword: "NewPassword456!",
        }),
      ).rejects.toMatchObject({ status: 410 });
    });

    it("should refuse completions past the per-IP cap with a 429", async ({
      expect,
    }) => {
      // Each completion is a guess at a 6-digit code; the per-code budget
      // bounds guesses per code, this bounds one address across intents.
      const { alepha, credentialService } = await setup();
      const complete = () =>
        credentialService.completePasswordReset({
          intentId: "550e8400-e29b-41d4-a716-446655440000",
          code: "123456",
          newPassword: "NewPassword456!",
        });

      await alepha.fork(async () => {
        alepha.store.set("alepha.http.request", {
          ip: `reset-cap-${crypto.randomUUID()}`,
        } as never);

        for (let i = 0; i < 30; i++) {
          await expect(complete()).rejects.toMatchObject({ status: 410 });
        }
        await expect(complete()).rejects.toMatchObject({ status: 429 });
      });
    });

    it("should reject invalid verification code", async ({ expect }) => {
      const { credentialService, userService, cryptoProvider, emailProvider } =
        await setup();

      await createUserWithCredentials(
        userService,
        credentialService,
        cryptoProvider,
        "wrongcode@example.com",
        "OldPassword123!",
      );

      const intent = await credentialService.createPasswordResetIntent(
        "wrongcode@example.com",
      );

      // Wait for email
      await expect.poll(() => emailProvider.records.length).toBe(1);

      await expect(
        credentialService.completePasswordReset({
          intentId: intent.intentId,
          code: "000000", // Wrong code
          newPassword: "NewPassword456!",
        }),
      ).rejects.toThrow(BadRequestError);
    });

    it("should not allow intent reuse after successful reset", async ({
      expect,
    }) => {
      const { credentialService, userService, cryptoProvider, emailProvider } =
        await setup();

      await createUserWithCredentials(
        userService,
        credentialService,
        cryptoProvider,
        "onetime@example.com",
        "OldPassword123!",
      );

      const intent = await credentialService.createPasswordResetIntent(
        "onetime@example.com",
      );

      // Extract code
      await expect.poll(() => emailProvider.records.length).toBe(1);
      const code = extractCode(emailProvider.records[0].body);

      // First completion should succeed
      await credentialService.completePasswordReset({
        intentId: intent.intentId,
        code,
        newPassword: "NewPassword456!",
      });

      // Second attempt should fail (intent deleted)
      await expect(
        credentialService.completePasswordReset({
          intentId: intent.intentId,
          code,
          newPassword: "AnotherPassword789!",
        }),
      ).rejects.toMatchObject({ status: 410 });
    });

    it("should invalidate all existing sessions after password reset", async ({
      expect,
    }) => {
      const {
        credentialService,
        userService,
        sessionService,
        cryptoProvider,
        emailProvider,
        dateTimeProvider,
      } = await setup();

      const user = await createUserWithCredentials(
        userService,
        credentialService,
        cryptoProvider,
        "sessions@example.com",
        "OldPassword123!",
      );

      // Create a session
      await sessionService.sessions().create({
        userId: user.id,
        refreshToken: crypto.randomUUID(),
        expiresAt: dateTimeProvider.now().add(1, "hour").toISOString(),
      });

      // Verify session exists
      const sessionsBefore = await sessionService.sessions().findMany({
        where: { userId: { eq: user.id } },
      });
      expect(sessionsBefore).toHaveLength(1);

      // Create password reset intent
      const intent = await credentialService.createPasswordResetIntent(
        "sessions@example.com",
      );

      // Extract code
      await expect.poll(() => emailProvider.records.length).toBe(1);
      const code = extractCode(emailProvider.records[0].body);

      // Complete password reset
      await credentialService.completePasswordReset({
        intentId: intent.intentId,
        code,
        newPassword: "NewPassword456!",
      });

      // Verify all sessions are invalidated
      const sessionsAfter = await sessionService.sessions().findMany({
        where: { userId: { eq: user.id } },
      });
      expect(sessionsAfter).toHaveLength(0);
    });

    it("should not allow old password after reset", async ({ expect }) => {
      const {
        credentialService,
        userService,
        sessionService,
        cryptoProvider,
        emailProvider,
      } = await setup();

      await createUserWithCredentials(
        userService,
        credentialService,
        cryptoProvider,
        "oldpass@example.com",
        "OldPassword123!",
      );

      // Verify old password works before reset
      const beforeReset = await sessionService.login(
        "credentials",
        "oldpass@example.com",
        "OldPassword123!",
      );
      expect(beforeReset?.email).toBe("oldpass@example.com");

      // Create intent and reset password
      const intent = await credentialService.createPasswordResetIntent(
        "oldpass@example.com",
      );

      await expect.poll(() => emailProvider.records.length).toBe(1);
      const code = extractCode(emailProvider.records[0].body);

      await credentialService.completePasswordReset({
        intentId: intent.intentId,
        code,
        newPassword: "NewPassword456!",
      });

      // Old password should no longer work (login throws error for invalid credentials)
      await expect(
        sessionService.login(
          "credentials",
          "oldpass@example.com",
          "OldPassword123!",
        ),
      ).rejects.toThrow();
    });
  });

  describe("Full password reset flow integration", () => {
    it("should complete full password reset flow", async ({ expect }) => {
      const {
        credentialService,
        userService,
        sessionService,
        cryptoProvider,
        emailProvider,
      } = await setup();

      // Create user
      await createUserWithCredentials(
        userService,
        credentialService,
        cryptoProvider,
        "fullflow@example.com",
        "OldPassword123!",
      );

      // Phase 1: Request password reset
      const intent = await credentialService.createPasswordResetIntent(
        "fullflow@example.com",
      );

      expect(intent.intentId).toBeDefined();
      expect(intent.expiresAt).toBeDefined();

      // Verify email was sent
      await expect.poll(() => emailProvider.records.length).toBe(1);
      expect(emailProvider.records[0].to).toBe("fullflow@example.com");
      const code = extractCode(emailProvider.records[0].body);

      // Phase 2: Complete password reset
      await credentialService.completePasswordReset({
        intentId: intent.intentId,
        code,
        newPassword: "NewSecurePassword789!",
      });

      // Verify new password works
      const user = await sessionService.login(
        "credentials",
        "fullflow@example.com",
        "NewSecurePassword789!",
      );

      expect(user?.email).toBe("fullflow@example.com");
    });
  });

  describe("resetPasswordAllowed=false", () => {
    it("should silently return intent when resetPasswordAllowed is false", async ({
      expect,
    }) => {
      const { alepha, credentialService, cryptoProvider } = await setup();

      // Register a separate realm with resetPasswordAllowed disabled
      const realmProvider = alepha.inject(RealmProvider);
      realmProvider.register("no-reset", {
        features: { notifications: true },
        settings: { resetPasswordAllowed: false },
      });

      // Create a user in the no-reset realm
      const user = await credentialService.users("no-reset").create({
        realm: "no-reset",
        email: "noreset@example.com",
        username: "noresetuser",
        roles: ["user"],
      });

      const hashedPassword = await cryptoProvider.hashPassword("Password123!");
      await credentialService.identities("no-reset").create({
        userId: user.id,
        provider: "credentials",
        password: hashedPassword,
      });

      // Request password reset - should return an intentId (security: doesn't reveal it's disabled)
      const result = await credentialService.createPasswordResetIntent(
        "noreset@example.com",
        "no-reset",
      );

      expect(result.intentId).toBeDefined();
      expect(result.expiresAt).toBeDefined();

      // No email should be sent
      const emailProvider = alepha.inject(MemoryEmailProvider);
      expect(emailProvider.records.length).toBe(0);

      // Completing the reset with the returned intentId should fail with 410
      // because the intent was never actually stored in the cache
      await expect(
        credentialService.completePasswordReset({
          intentId: result.intentId,
          code: "123456",
          newPassword: "NewPassword456!",
        }),
      ).rejects.toMatchObject({ status: 410 });
    });
  });

  describe("Password policy enforcement during reset", () => {
    it("should reject password that violates realm policy", async ({
      expect,
    }) => {
      const { alepha, credentialService, cryptoProvider } = await setup();

      // Register a realm with strict password policy
      const realmProvider = alepha.inject(RealmProvider);
      realmProvider.register("strict-policy", {
        features: { notifications: true },
        settings: {
          resetPasswordAllowed: true,
          passwordPolicy: {
            minLength: 8,
            requireUppercase: true,
            requireLowercase: true,
            requireNumbers: true,
            requireSpecialCharacters: false,
          },
        },
      });

      // Create a user in the strict-policy realm
      const user = await credentialService.users("strict-policy").create({
        realm: "strict-policy",
        email: "strict@example.com",
        username: "strictuser",
        roles: ["user"],
      });

      const hashedPassword =
        await cryptoProvider.hashPassword("OldPassword123!");
      await credentialService.identities("strict-policy").create({
        userId: user.id,
        provider: "credentials",
        password: hashedPassword,
      });

      // Create intent
      const intent = await credentialService.createPasswordResetIntent(
        "strict@example.com",
        "strict-policy",
      );

      // Extract code from email
      const emailProvider = alepha.inject(MemoryEmailProvider);
      await expect.poll(() => emailProvider.records.length).toBe(1);
      const code = extractCode(emailProvider.records[0].body);

      // Try to complete with a password that has no uppercase and no numbers
      await expect(
        credentialService.completePasswordReset({
          intentId: intent.intentId,
          code,
          newPassword: "alllowercase",
        }),
      ).rejects.toThrow(BadRequestError);

      // The verification code should NOT be consumed - can retry with a valid password
      await credentialService.completePasswordReset({
        intentId: intent.intentId,
        code,
        newPassword: "ValidRetry123",
      });
    });

    it("should accept password that meets realm policy", async ({ expect }) => {
      const { alepha, credentialService, cryptoProvider } = await setup();

      // Register a realm with strict password policy
      const realmProvider = alepha.inject(RealmProvider);
      realmProvider.register("strict-accept", {
        features: { notifications: true },
        settings: {
          resetPasswordAllowed: true,
          passwordPolicy: {
            minLength: 8,
            requireUppercase: true,
            requireLowercase: true,
            requireNumbers: true,
            requireSpecialCharacters: false,
          },
        },
      });

      // Create a user in the strict-accept realm
      const user = await credentialService.users("strict-accept").create({
        realm: "strict-accept",
        email: "accept@example.com",
        username: "acceptuser",
        roles: ["user"],
      });

      const hashedPassword =
        await cryptoProvider.hashPassword("OldPassword123!");
      await credentialService.identities("strict-accept").create({
        userId: user.id,
        provider: "credentials",
        password: hashedPassword,
      });

      // Create intent
      const intent = await credentialService.createPasswordResetIntent(
        "accept@example.com",
        "strict-accept",
      );

      // Extract code from email
      const emailProvider = alepha.inject(MemoryEmailProvider);
      await expect.poll(() => emailProvider.records.length).toBe(1);
      const code = extractCode(emailProvider.records[0].body);

      // Complete with a password that meets the policy
      await credentialService.completePasswordReset({
        intentId: intent.intentId,
        code,
        newPassword: "ValidPass123",
      });
    });
  });

  describe("Per-target cooldown", () => {
    it("should not resend before the cooldown expires, and resend after", async ({
      expect,
    }) => {
      const {
        credentialService,
        userService,
        cryptoProvider,
        dateTimeProvider,
        emailProvider,
      } = await setup();

      await createUserWithCredentials(
        userService,
        credentialService,
        cryptoProvider,
        "cooldown@example.com",
        "OldPassword123!",
      );

      await credentialService.createPasswordResetIntent("cooldown@example.com");
      await expect.poll(() => emailProvider.records.length).toBe(1);

      // Second request inside the window is silently absorbed, the caller
      // still gets an intent, but no second mail goes out.
      await credentialService.createPasswordResetIntent("cooldown@example.com");
      expect(emailProvider.records.length).toBe(1);

      await dateTimeProvider.travel(91, "seconds");

      await credentialService.createPasswordResetIntent("cooldown@example.com");
      await expect.poll(() => emailProvider.records.length).toBe(2);
    });
  });

  describe("Captcha on password reset", () => {
    const setupCaptchaRealm = async () => {
      const ctx = await setup();
      const realmProvider = ctx.alepha.inject(RealmProvider);
      realmProvider.register("captcha-realm", {
        features: { notifications: true },
        settings: { resetPasswordAllowed: true, captchaRequired: true },
      });

      const user = await ctx.credentialService.users("captcha-realm").create({
        realm: "captcha-realm",
        email: "captcha@example.com",
        username: "captchauser",
        roles: ["user"],
      });
      const hashedPassword =
        await ctx.cryptoProvider.hashPassword("OldPassword123!");
      await ctx.credentialService.identities("captcha-realm").create({
        userId: user.id,
        provider: "credentials",
        password: hashedPassword,
      });

      return { ...ctx, captcha: ctx.alepha.inject(MemoryCaptchaProvider) };
    };

    it("should reject a request with no token when the realm requires captcha", async ({
      expect,
    }) => {
      const { credentialService, emailProvider } = await setupCaptchaRealm();

      await expect(
        credentialService.createPasswordResetIntent(
          "captcha@example.com",
          "captcha-realm",
        ),
      ).rejects.toThrow(BadRequestError);

      // The point of the gate: no mail leaves in our name.
      expect(emailProvider.records.length).toBe(0);
    });

    it("should reject a request whose token fails verification", async ({
      expect,
    }) => {
      const { credentialService, emailProvider, captcha } =
        await setupCaptchaRealm();
      captcha.reject();

      await expect(
        credentialService.createPasswordResetIntent(
          "captcha@example.com",
          "captcha-realm",
          "bad-token",
        ),
      ).rejects.toThrow(BadRequestError);

      expect(captcha.wasVerified("bad-token")).toBe(true);
      expect(emailProvider.records.length).toBe(0);
    });

    it("should proceed when the token verifies", async ({ expect }) => {
      const { credentialService, emailProvider, captcha } =
        await setupCaptchaRealm();

      const result = await credentialService.createPasswordResetIntent(
        "captcha@example.com",
        "captcha-realm",
        "good-token",
      );

      expect(result.intentId).toBeDefined();
      expect(captcha.wasVerified("good-token")).toBe(true);
      await expect.poll(() => emailProvider.records.length).toBe(1);
    });

    it("should not require a token when the realm does not ask for one", async ({
      expect,
    }) => {
      const { credentialService, userService, cryptoProvider, captcha } =
        await setup();

      await createUserWithCredentials(
        userService,
        credentialService,
        cryptoProvider,
        "nocaptcha@example.com",
        "OldPassword123!",
      );

      const result = await credentialService.createPasswordResetIntent(
        "nocaptcha@example.com",
      );

      expect(result.intentId).toBeDefined();
      // Never called: the realm did not ask, so no verification happened.
      expect(captcha.records.length).toBe(0);
    });
  });
});
