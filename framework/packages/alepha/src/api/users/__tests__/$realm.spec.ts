import { Alepha, z } from "alepha";
import { ParameterProvider } from "alepha/api/parameters";
import { AlephaOrmTestPostgres } from "alepha/orm";
import { AlephaSecurity, CryptoProvider } from "alepha/security";
import { describe, it } from "vitest";

import {
  $realm,
  RealmProvider,
  realmCodeOnlySettingKeys,
  RegistrationService,
  SessionService,
  UserService,
} from "../index.ts";

describe("alepha/api/users - $realm with parameters", () => {
  it("should create settingsParameter when features.parameters is true", async ({
    expect,
  }) => {
    const alepha = Alepha.create();
    alepha.with(AlephaOrmTestPostgres);
    alepha.with(AlephaSecurity);
    alepha.with(() => {
      return { realm: $realm({ features: { parameters: true } }) };
    });
    await alepha.start();

    const realmProvider = alepha.inject(RealmProvider);
    const realm = realmProvider.getRealm();

    expect(realm.settingsParameter).toBeDefined();
    expect(realm.settingsParameter!.name).toBe("api.realms.users");
  });

  it("should not create settingsParameter when features.parameters is false", async ({
    expect,
  }) => {
    const alepha = Alepha.create();
    alepha.with(AlephaOrmTestPostgres);
    alepha.with(AlephaSecurity);
    alepha.with(() => {
      return { realm: $realm() };
    });
    await alepha.start();

    const realmProvider = alepha.inject(RealmProvider);
    const realm = realmProvider.getRealm();

    expect(realm.settingsParameter).toBeUndefined();
  });

  it("should return dynamic settings via getSettings() after parameter set", async ({
    expect,
  }) => {
    const alepha = Alepha.create();
    alepha.with(AlephaOrmTestPostgres);
    alepha.with(AlephaSecurity);
    alepha.with(() => {
      return { realm: $realm({ features: { parameters: true } }) };
    });
    await alepha.start();

    const realmProvider = alepha.inject(RealmProvider);
    const realm = realmProvider.getRealm();

    // Default settings
    const settingsA = await realm.getSettings();
    expect(settingsA.registrationAllowed).toBe(true);

    // Update via parameter
    await realm.settingsParameter!.set({
      ...settingsA,
      registrationAllowed: false,
    });

    // New settings reflected
    const settingsB = await realm.getSettings();
    expect(settingsB.registrationAllowed).toBe(false);
  });

  it("should use build-time settings as parameter default", async ({
    expect,
  }) => {
    const alepha = Alepha.create();
    alepha.with(AlephaOrmTestPostgres);
    alepha.with(AlephaSecurity);
    alepha.with(() => {
      return {
        realm: $realm({
          features: { parameters: true },
          settings: { registrationAllowed: false },
        }),
      };
    });
    await alepha.start();

    const realmProvider = alepha.inject(RealmProvider);
    const realm = realmProvider.getRealm();

    // Default should be the build-time config, not the atom default
    const settings = await realm.getSettings();
    expect(settings.registrationAllowed).toBe(false);
  });

  it("should enforce dynamically changed registration setting", async ({
    expect,
  }) => {
    const alepha = Alepha.create();
    alepha.with(AlephaOrmTestPostgres);
    alepha.with(AlephaSecurity);
    alepha.with(() => {
      return { realm: $realm({ features: { parameters: true } }) };
    });
    await alepha.start();

    const realmProvider = alepha.inject(RealmProvider);
    const registrationService = alepha.inject(RegistrationService);
    const realm = realmProvider.getRealm();

    // Registration works with defaults
    const intent = await registrationService.createRegistrationIntent({
      email: "test@example.com",
      password: "SecurePassword123!",
    });
    expect(intent.intentId).toBeDefined();

    // Disable registration via parameter
    const currentSettings = await realm.getSettings();
    await realm.settingsParameter!.set({
      ...currentSettings,
      registrationAllowed: false,
    });

    // Registration now rejected
    await expect(
      registrationService.createRegistrationIntent({
        email: "test2@example.com",
        password: "SecurePassword123!",
      }),
    ).rejects.toThrow("Registration is not allowed");
  });

  it("keeps the code-only keys out of the parameter's schema and default", async ({
    expect,
  }) => {
    const alepha = Alepha.create();
    alepha.with(AlephaOrmTestPostgres);
    alepha.with(AlephaSecurity);
    alepha.with(() => {
      return { realm: $realm({ features: { parameters: true } }) };
    });
    await alepha.start();

    const realm = alepha.inject(RealmProvider).getRealm();
    const shape = Object.keys(z.schema.shape(realm.settingsParameter!.schema));
    const stored = (await realm.settingsParameter!.get()) as Record<
      string,
      unknown
    >;
    for (const key of realmCodeOnlySettingKeys) {
      expect(shape).not.toContain(key);
      expect(stored).not.toHaveProperty(key);
    }
    expect(shape).toContain("registrationAllowed");
  });

  it("ignores a stored row's defaultRoles and adminEmails: the code decides", async ({
    expect,
  }) => {
    const alepha = Alepha.create();
    alepha.with(AlephaOrmTestPostgres);
    alepha.with(AlephaSecurity);
    alepha.with(() => {
      return {
        realm: $realm({
          features: { parameters: true },
          settings: { defaultRoles: ["user"], adminEmails: [] },
        }),
      };
    });
    await alepha.start();

    const realm = alepha.inject(RealmProvider).getRealm();
    const sessionService = alepha.inject(SessionService);
    const registrationService = alepha.inject(RegistrationService);
    const userService = alepha.inject(UserService);
    const cryptoProvider = alepha.inject(CryptoProvider);

    // A row written before the keys became code only, as an operator who
    // could edit parameters would have left it: every new account an admin,
    // and one more address promoted.
    const current = (await realm.getSettings()) as Record<string, unknown>;
    await alepha.inject(ParameterProvider).save(
      realm.settingsParameter!.name,
      {
        ...current,
        defaultRoles: ["admin"],
        adminEmails: ["intruder@example.com"],
        registrationAllowed: false,
      },
      "old-hash",
    );
    await realm.settingsParameter!.reload();

    const settings = await realm.getSettings();
    expect(settings.defaultRoles).toEqual(["user"]);
    expect(settings.adminEmails).toEqual([]);
    // The runtime keys of the same row still apply.
    expect(settings.registrationAllowed).toBe(false);
    // The migration dropped them from the row.
    const stored = (await realm.settingsParameter!.get()) as Record<
      string,
      unknown
    >;
    expect(stored).not.toHaveProperty("defaultRoles");
    expect(stored).not.toHaveProperty("adminEmails");

    // A value saved with them (an older admin screen) changes nothing either.
    await realm.settingsParameter!.set({
      ...current,
      registrationAllowed: true,
      defaultRoles: ["admin"],
      adminEmails: ["intruder@example.com"],
    } as never);
    expect((await realm.getSettings()).defaultRoles).toEqual(["user"]);

    // A new account gets the code's roles.
    const intent = await registrationService.createRegistrationIntent({
      email: "newcomer@example.com",
      password: "SecurePassword123!",
    });
    expect(intent.intentId).toBeDefined();
    const created = await userService.createUser({
      email: "created@example.com",
    });
    expect(created.roles).toEqual(["user"]);

    // The listed address is not promoted on sign-in.
    const intruder = await userService.users().create({
      email: "intruder@example.com",
      roles: ["user"],
    });
    await sessionService.identities().create({
      userId: intruder.id,
      provider: "credentials",
      password: await cryptoProvider.hashPassword("SecurePassword123!"),
    });
    const loggedIn = await sessionService.login(
      "credentials",
      "intruder@example.com",
      "SecurePassword123!",
    );
    expect(loggedIn.roles).not.toContain("admin");
  });
});
