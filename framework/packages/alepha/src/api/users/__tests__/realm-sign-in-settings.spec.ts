import { Alepha } from "alepha";
import { ParameterProvider } from "alepha/api/parameters";
import { MemoryEmailProvider } from "alepha/email";
import { AlephaOrmTestPostgres } from "alepha/orm";
import {
  AlephaSecurity,
  CryptoProvider,
  InvalidCredentialsError,
} from "alepha/security";
import { describe, it } from "vitest";

import {
  $realm,
  AlephaApiUsers,
  CredentialService,
  type RealmAuthSettings,
  RealmProvider,
  type RealmOptions,
  RegistrationService,
  SessionService,
  UserService,
} from "../index.ts";

/**
 * `settings.signIn`: the ordered list of sign-in methods that replaced
 * `passkeys`, its boot checks, its parameter-save checks and the migration of
 * a stored row written before it.
 */
describe("alepha/api/users - settings.signIn", () => {
  const provider = async () => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } });
    alepha.with(AlephaOrmTestPostgres);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaApiUsers);
    await alepha.start();
    return alepha.inject(RealmProvider);
  };

  const boot = async (options: RealmOptions) => {
    class App {
      realm = $realm(options);
    }
    const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } });
    alepha.with(AlephaOrmTestPostgres);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaApiUsers);
    alepha.with(App);
    await alepha.start();
    return alepha;
  };

  describe("the one reader", () => {
    it("answers the password alone for a missing or empty list", async ({
      expect,
    }) => {
      const realms = await provider();
      expect(realms.signInMethods({})).toEqual(["password"]);
      expect(realms.signInMethods({ signIn: null })).toEqual(["password"]);
      expect(realms.signInMethods({ signIn: [] })).toEqual(["password"]);
      expect(realms.signInMethods({ signIn: ["code", "passkey"] })).toEqual([
        "code",
        "passkey",
      ]);
      expect(realms.offersSignIn({}, "passkey")).toBe(false);
      expect(realms.offersSignIn({}, "password")).toBe(true);
    });

    it("defaults a realm that sets nothing to the password alone", async ({
      expect,
    }) => {
      const realms = await provider();
      const realm = realms.register("plain", {});
      expect(realm.settings.signIn).toEqual(["password"]);
    });

    it("keeps every combination in the order given", async ({ expect }) => {
      const realms = await provider();
      for (const signIn of [
        ["code"],
        ["code", "password", "passkey"],
        ["password", "code"],
        ["password"],
        ["passkey", "password"],
      ] as RealmAuthSettings["signIn"][]) {
        const realm = realms.register(`r${signIn.join("")}`, {
          features: { notifications: true },
          settings: { signIn },
        });
        expect(realms.signInMethods(realm.settings)).toEqual(signIn);
      }
    });

    it("refuses an empty list and a method listed twice", async ({
      expect,
    }) => {
      const { realmAuthSettingsAtom } =
        await import("../atoms/realmAuthSettingsAtom.ts");
      const signIn = realmAuthSettingsAtom.schema.shape.signIn;
      expect(signIn.safeParse([]).success).toBe(false);
      expect(signIn.safeParse(["code", "code"]).success).toBe(false);
      expect(signIn.safeParse(["sms"]).success).toBe(false);
      expect(signIn.safeParse(["code", "passkey"]).success).toBe(true);
    });
  });

  describe("boot checks", () => {
    it("refuses code without notifications", async ({ expect }) => {
      const realms = await provider();
      expect(() =>
        realms.register("no-mail", { settings: { signIn: ["code"] } }),
      ).toThrow(/"code".*features\.notifications is off/);
    });

    it("refuses code with no email field", async ({ expect }) => {
      const realms = await provider();
      expect(() =>
        realms.register("no-email", {
          features: { notifications: true },
          settings: { signIn: ["code"], email: "none", username: "required" },
        }),
      ).toThrow(/settings\.email is "none"/);
    });

    it("refuses code with registration open and phoneNumber required", async ({
      expect,
    }) => {
      const realms = await provider();
      expect(() =>
        realms.register("req-phone", {
          features: { notifications: true },
          settings: { signIn: ["code"], phoneNumber: "required" },
        }),
      ).toThrow(/requires phoneNumber/);
    });

    it("accepts code with registration open and a required username or names: the profile step asks them", async ({
      expect,
    }) => {
      const realms = await provider();
      for (const field of ["username", "firstNameLastName"] as const) {
        expect(() =>
          realms.register(`req-${field}`, {
            features: { notifications: true },
            settings: { signIn: ["code"], [field]: "required" },
          }),
        ).not.toThrow();
      }
    });

    it("accepts code with a required field once registration is closed, and username email", async ({
      expect,
    }) => {
      const realms = await provider();
      expect(() =>
        realms.register("closed", {
          features: { notifications: true },
          settings: {
            signIn: ["code"],
            registrationAllowed: false,
            username: "required",
          },
        }),
      ).not.toThrow();
      expect(() =>
        realms.register("derived", {
          features: { notifications: true },
          settings: { signIn: ["code"], username: "email" },
        }),
      ).not.toThrow();
    });

    it("refuses passkey alone unless an OAuth provider creates accounts", async ({
      expect,
    }) => {
      const realms = await provider();
      expect(() =>
        realms.register("passkey-only", { settings: { signIn: ["passkey"] } }),
      ).toThrow(/only "passkey".*no OAuth provider/);
      expect(() =>
        realms.register("passkey-oauth", {
          identities: { google: true },
          settings: { signIn: ["passkey"] },
        }),
      ).not.toThrow();
      expect(() =>
        realms.register("passkey-code", {
          features: { notifications: true },
          settings: { signIn: ["passkey", "code"] },
        }),
      ).not.toThrow();
    });

    it("refuses password listed without the password provider, and boots an OAuth-only realm that lists nothing", async ({
      expect,
    }) => {
      const realms = await provider();
      expect(() =>
        realms.register("oauth-only", {
          identities: {},
          settings: { signIn: ["password"] },
        }),
      ).toThrow(/"password".*identities\.credentials is off/);
      expect(() =>
        realms.register("oauth-quiet", { identities: {} }),
      ).not.toThrow();
    });

    it("keeps registration open without the password provider when the realm signs in by code", async ({
      expect,
    }) => {
      const alepha = await boot({
        identities: {},
        features: { notifications: true },
        settings: { signIn: ["code"] },
      });
      const realm = alepha.inject(RealmProvider).getRealm();
      expect(realm.settings.registrationAllowed).toBe(true);

      const closed = await boot({ identities: {} });
      expect(
        closed.inject(RealmProvider).getRealm().settings.registrationAllowed,
      ).toBe(false);
    });
  });

  describe("no password in signIn", () => {
    const passwordUser = async (alepha: Alepha) => {
      const email = `nopw-${globalThis.crypto.randomUUID().slice(0, 8)}@example.com`;
      const user = await alepha
        .inject(UserService)
        .users()
        .create({ email, roles: ["user"], enabled: true });
      await alepha
        .inject(SessionService)
        .identities()
        .create({
          provider: "credentials",
          providerUserId: email,
          userId: user.id,
          password: await alepha
            .inject(CryptoProvider)
            .hashPassword("Secret-123"),
        });
      return email;
    };

    it("refuses a right password with the error of a wrong one", async ({
      expect,
    }) => {
      const alepha = await boot({
        features: { notifications: true },
        settings: { signIn: ["code", "passkey"] },
      });
      const email = await passwordUser(alepha);
      await expect(
        alepha.inject(SessionService).login("credentials", email, "Secret-123"),
      ).rejects.toThrow(InvalidCredentialsError);

      const open = await boot({});
      const known = await passwordUser(open);
      const user = await open
        .inject(SessionService)
        .login("credentials", known, "Secret-123");
      expect(user.email).toBe(known);
    });

    it("sends no reset code, whatever resetPasswordAllowed says", async ({
      expect,
    }) => {
      const alepha = await boot({
        features: { notifications: true },
        settings: { signIn: ["code", "passkey"], resetPasswordAllowed: true },
      });
      const email = await passwordUser(alepha);
      const intent = await alepha
        .inject(CredentialService)
        .createPasswordResetIntent(email);
      expect(intent.intentId).toBeTruthy();
      expect(alepha.inject(MemoryEmailProvider).records).toHaveLength(0);
    });

    it("refuses a password registration, whatever registrationAllowed says", async ({
      expect,
    }) => {
      const alepha = await boot({
        features: { notifications: true },
        settings: { signIn: ["code", "passkey"], registrationAllowed: true },
      });
      await expect(
        alepha.inject(RegistrationService).createRegistrationIntent({
          email: "new@example.com",
          password: "Secret-123",
        } as never),
      ).rejects.toThrow("Registration is not allowed");
    });
  });

  describe("the stored row", () => {
    const withParameters = (settings: Partial<RealmAuthSettings> = {}) =>
      boot({
        features: { parameters: true },
        settings,
      });

    it("refuses a save that turns on code without notifications, with a 400", async ({
      expect,
    }) => {
      const alepha = await withParameters();
      const realm = alepha.inject(RealmProvider).getRealm();
      const current = await realm.getSettings();

      const refused = await realm
        .settingsParameter!.set({ ...current, signIn: ["code"] })
        .then(() => undefined)
        .catch(
          (error: unknown) => error as { status?: number; message: string },
        );
      expect(refused?.status).toBe(400);
      expect(refused?.message).toMatch(/features\.notifications is off/);
      expect((await realm.getSettings()).signIn).toEqual(["password"]);

      await realm.settingsParameter!.set({
        ...current,
        signIn: ["password", "passkey"],
      });
      expect((await realm.getSettings()).signIn).toEqual([
        "password",
        "passkey",
      ]);
    });

    const migrated = async (stored: Record<string, unknown>) => {
      const alepha = await withParameters();
      const realm = alepha.inject(RealmProvider).getRealm();
      const current = (await realm.getSettings()) as Record<string, unknown>;
      const { signIn: _, ...rest } = current;
      // A row written by the previous schema: another hash, a `passkeys` key
      // or none, and no `signIn`.
      await alepha
        .inject(ParameterProvider)
        .save(
          realm.settingsParameter!.name,
          { ...rest, ...stored },
          "old-hash",
        );
      await realm.settingsParameter!.reload();
      return (await realm.getSettings()) as Record<string, unknown>;
    };

    it('turns passkeys "optional" into a password and a passkey', async ({
      expect,
    }) => {
      const settings = await migrated({ passkeys: "optional" });
      expect(settings.signIn).toEqual(["password", "passkey"]);
      expect(settings).not.toHaveProperty("passkeys");
    });

    it('turns passkeys "disabled" into the password alone', async ({
      expect,
    }) => {
      const settings = await migrated({ passkeys: "disabled" });
      expect(settings.signIn).toEqual(["password"]);
      expect(settings).not.toHaveProperty("passkeys");
    });

    it("turns a row with no passkeys key into the password alone", async ({
      expect,
    }) => {
      const settings = await migrated({});
      expect(settings.signIn).toEqual(["password"]);
    });
  });
});
