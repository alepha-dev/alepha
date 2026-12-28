import { DateTimeProvider } from "alepha/datetime";
import { describe, it, vi } from "vitest";

import { publicRealmSettingsSchema } from "../schemas/realmConfigSchema.ts";
import { PasskeyService } from "../services/PasskeyService.ts";
import { PasskeyHarness } from "./passkeyHarness.ts";

const drivers = [
  ["SQLite", "sqlite://:memory:"],
  ["Postgres", undefined],
] as const;

describe.each(drivers)(
  "alepha/api/users - passkeys on %s",
  (_, databaseUrl) => {
    const boot = (options: Parameters<typeof PasskeyHarness.boot>[0] = {}) =>
      PasskeyHarness.boot({ databaseUrl, ...options });

    it("adds a passkey on a password account, with the current password", async ({
      expect,
    }) => {
      const h = await boot();
      const browser = await h.signIn(await h.user());

      expect((await browser.list()).proof).toBe("password");
      const added = await browser.addPasskey({ currentPassword: "Secret-123" });
      expect(added.status).toBe(200);
      expect(added.body.name).toBe("Laptop");

      const list = await browser.list();
      expect(list.items).toHaveLength(1);
      expect(list.items[0]).toMatchObject({
        name: "Laptop",
        backedUp: true,
        usable: true,
      });
      expect(list.items[0].publicKey).toBeUndefined();

      // The next enrolment excludes the credential already held.
      const options = await browser.call(
        "POST",
        "/api/users/me/passkeys/options",
      );
      expect(options.body.excludeCredentials).toHaveLength(1);
      expect(options.body.authenticatorSelection.residentKey).toBe("required");
      expect(options.body.attestation).toBe("none");
      await expect(h.device.create(options.body)).rejects.toThrow(
        "excluded credentials",
      );
    });

    it("refuses a wrong or missing password, and an assertion in its place", async ({
      expect,
    }) => {
      const h = await boot();
      const browser = await h.signIn(await h.user());

      const wrong = await browser.addPasskey({ currentPassword: "nope" });
      expect(wrong.status).toBe(400);
      expect(wrong.body.name).toBe("PASSKEY_PASSWORD_PROOF");
      expect(wrong.body.message).toBe("Current password is incorrect");

      const missing = await browser.addPasskey();
      expect(missing.body.name).toBe("PASSKEY_PASSWORD_PROOF");
      expect(missing.body.data.reason).toBe("missing");

      // A password account proves with its password, even with a passkey to
      // hand.
      await browser.addPasskey({ currentPassword: "Secret-123" });
      const assertion = await browser
        .call("POST", "/api/users/me/passkeys/proof/options")
        .then((it) => h.device.get(it.body));
      const instead = await browser.addPasskey(
        { assertion },
        "Phone",
        h.newDevice(),
      );
      expect(instead.body.name).toBe("PASSKEY_PASSWORD_PROOF");
      expect((await browser.list()).items).toHaveLength(1);
    });

    it("clears the challenge after a write, so the response cannot be posted twice", async ({
      expect,
    }) => {
      const h = await boot();
      const browser = await h.signIn(await h.user());
      const proof = { currentPassword: "Secret-123" };

      const options = await browser.call(
        "POST",
        "/api/users/me/passkeys/options",
      );
      const credential = await h.device.create(options.body);
      const first = await browser.call("POST", "/api/users/me/passkeys", {
        credential,
        proof,
      });
      expect(first.status).toBe(200);
      const again = await browser.call("POST", "/api/users/me/passkeys", {
        credential,
        proof,
      });
      expect(again.body.name).toBe("PASSKEY_CHALLENGE");
    });

    it("asks a passkey-only account for a user-verified assertion from its own passkeys", async ({
      expect,
    }) => {
      const h = await boot();
      const browser = await h.signIn(await h.user(), { dropPassword: true });

      // No password and no passkey: the session alone.
      expect((await browser.list()).proof).toBe("none");
      expect((await browser.addPasskey()).status).toBe(200);
      expect((await browser.list()).proof).toBe("passkey");

      const phone = h.newDevice();
      expect(
        (await browser.addPasskey(undefined, "Phone", phone)).body.name,
      ).toBe("PASSKEY_ASSERTION_PROOF");

      const unverified = await browser.stepUp({ userVerified: false });
      expect(
        (await browser.addPasskey({ assertion: unverified }, "Phone", phone))
          .body.data.reason,
      ).toBe("invalid");

      // Step-up by the first passkey, then a second one is added.
      const proof = await browser.stepUp();
      const second = await browser.addPasskey(
        { assertion: proof },
        "Phone",
        phone,
      );
      expect(second.status).toBe(200);
      const list = await browser.list();
      expect(list.items.map((it) => it.name)).toEqual(["Laptop", "Phone"]);
      expect(list.items[0].lastUsedAt).toBeDefined();
    });

    describe("a lost passkey, on a realm that signs in by email code", () => {
      const lost = async (settings: Record<string, unknown> = {}) => {
        const h = await boot({
          settings: { signIn: ["code", "passkey", "password"], ...settings },
          features: { notifications: true },
        });
        const user = await h.user();
        const browser = await h.signIn(user, { dropPassword: true });
        await browser.addPasskey();
        const mails = () =>
          h.email.records.filter((it) => it.to === user.email);
        const code = async () => {
          const sent = await browser.call(
            "POST",
            "/api/users/me/passkeys/proof/code",
          );
          const mail = mails().findLast(
            (it) => it.subject === "Your code to change your passkeys",
          );
          return {
            sent,
            mail,
            code: />\s*(\d{6})\s*</.exec(mail?.body ?? "")?.[1] ?? "",
          };
        };
        return { h, user, browser, mails, code };
      };

      it("adds a new passkey, then removes the lost one, each with a fresh emailed code", async ({
        expect,
      }) => {
        const { h, user, browser, mails, code } = await lost();
        const list = await browser.list();
        expect(list).toMatchObject({ proof: "passkey", emailCode: true });

        const first = await code();
        expect(first.sent.status).toBe(200);
        expect(first.sent.body.sentTo).not.toBe(user.email);
        expect(first.mail?.subject).toBe("Your code to change your passkeys");
        const phone = h.newDevice();
        const added = await browser.addPasskey(
          { emailCode: first.code },
          "Phone",
          phone,
        );
        expect(added.status).toBe(200);
        await vi.waitFor(() =>
          expect(mails().map((it) => it.subject)).toContain(
            "A passkey was added to your account",
          ),
        );

        // Single use.
        const path = `/api/users/me/passkeys/${list.items[0].id}`;
        const again = await browser.call("DELETE", path, {
          proof: { emailCode: first.code },
        });
        expect(again.body.name).toBe("PASSKEY_CODE_PROOF");

        const second = await code();
        const removed = await browser.call("DELETE", path, {
          proof: { emailCode: second.code },
        });
        expect(removed.status).toBe(200);
        await vi.waitFor(() =>
          expect(mails().map((it) => it.subject)).toContain(
            "A passkey was removed from your account",
          ),
        );
        expect((await browser.list()).items.map((it) => it.name)).toEqual([
          "Phone",
        ]);
      });

      it("refuses a wrong code, and a code nobody asked for", async ({
        expect,
      }) => {
        const { h, browser, code } = await lost();
        const add = (emailCode: string) =>
          browser.addPasskey({ emailCode }, "Phone", h.newDevice());
        expect((await add("123456")).body.name).toBe("PASSKEY_CODE_PROOF");
        const sent = await code();
        const wrong = sent.code === "000000" ? "000001" : "000000";
        expect((await add(wrong)).body.name).toBe("PASSKEY_CODE_PROOF");
        expect((await browser.list()).items).toHaveLength(1);
      });

      it("takes no code for another change, on another realm, or for an unproven address", async ({
        expect,
      }) => {
        const { browser, code } = await lost();
        const sent = await code();
        await browser.call("POST", "/api/users/me/mfa/totp/enroll");
        const totp = await browser.call(
          "POST",
          "/api/users/me/mfa/totp/activate",
          { code: "123456", proof: { emailCode: sent.code } },
        );
        expect(totp.body.name).toBe("PASSKEY_ASSERTION_PROOF");

        const other = await lost({ signIn: ["passkey", "password"] });
        expect((await other.browser.list()).emailCode).toBe(false);
        expect((await other.code()).sent.body.name).toBe(
          "PASSKEY_ASSERTION_PROOF",
        );

        const unproven = await lost();
        await unproven.h.realm
          .userRepository()
          .updateById(unproven.user.id, { emailVerified: false });
        expect((await unproven.browser.list()).emailCode).toBe(false);
        expect((await unproven.code()).sent.status).toBe(400);
      });

      it("keeps asking a password account for its password", async ({
        expect,
      }) => {
        const h = await boot({
          settings: { signIn: ["code", "passkey", "password"] },
          features: { notifications: true },
        });
        const browser = await h.signIn(await h.user());
        await browser.addPasskey({ currentPassword: "Secret-123" });
        expect(await browser.list()).toMatchObject({
          proof: "password",
          emailCode: false,
        });
        const refused = await browser.addPasskey(
          { emailCode: "123456" },
          "Phone",
          h.newDevice(),
        );
        expect(refused.body.name).toBe("PASSKEY_PASSWORD_PROOF");
      });
    });

    it("refuses a proof signed by another account's passkey", async ({
      expect,
    }) => {
      const h = await boot();
      const alice = await h.signIn(await h.user(), { dropPassword: true });
      await alice.addPasskey();
      const bob = await h.signIn(await h.user(), { dropPassword: true });
      const bobDevice = h.newDevice();
      await bob.addPasskey(undefined, "Bob's", bobDevice);
      const bobCredential = bobDevice.credentials()[0]!;

      // Alice's step-up challenge, answered by Bob's passkey.
      const options = await alice.call(
        "POST",
        "/api/users/me/passkeys/proof/options",
      );
      const assertion = await bobDevice.get(
        { ...options.body, allowCredentials: [] },
        { credentialId: bobCredential.id },
      );
      const refused = await alice.addPasskey(
        { assertion },
        "Second",
        h.newDevice(),
      );
      expect(refused.body.name).toBe("PASSKEY_ASSERTION_PROOF");
      expect(refused.body.data.reason).toBe("invalid");
    });

    it("passes on the session alone when the only passkey is unusable here", async ({
      expect,
    }) => {
      const h = await boot();
      const user = await h.user();
      const browser = await h.signIn(user, { dropPassword: true });
      await h.realm.identityRepository().create({
        userId: user.id,
        provider: "passkey",
        providerUserId: "b3RoZXItaG9zdA",
        providerData: {
          publicKey: {
            kty: "EC",
            alg: "ES256",
            crv: "P-256",
            x: "AA",
            y: "AA",
          },
          signCount: 0,
          transports: [],
          aaguid: "00000000-0000-0000-0000-000000000000",
          backupEligible: false,
          backedUp: false,
          rpId: "other.example.test",
          name: "Old host",
          createdAt: h.alepha.inject(DateTimeProvider).nowISOString(),
        },
      });

      const list = await browser.list();
      expect(list.proof).toBe("none");
      expect(list.items[0]).toMatchObject({ name: "Old host", usable: false });
      expect((await browser.addPasskey()).status).toBe(200);
    });

    it("answers 429 to a passkey removal once the password budget is spent", async ({
      expect,
    }) => {
      const h = await boot({
        settings: {
          loginRateLimit: { accountMaxAttempts: 3 },
        } as never,
      });
      const browser = await h.signIn(await h.user());
      await browser.addPasskey({ currentPassword: "Secret-123" });
      const [passkey] = (await browser.list()).items;
      const remove = (currentPassword: string) =>
        browser.call("DELETE", `/api/users/me/passkeys/${passkey.id}`, {
          proof: { currentPassword },
        });

      for (let i = 0; i < 3; i++) {
        const wrong = await remove(`guess-${i}`);
        expect(wrong.status).toBe(400);
        expect(wrong.body.name).toBe("PASSKEY_PASSWORD_PROOF");
      }

      // The right password now meets the spent budget, said as such.
      expect((await remove("Secret-123")).status).toBe(429);
      expect(
        (
          await browser.addPasskey(
            { currentPassword: "Secret-123" },
            "Phone",
            h.newDevice(),
          )
        ).status,
      ).toBe(429);
      expect((await browser.list()).items).toHaveLength(1);
    });

    it("never removes the last way to sign in, and counts a usable passkey as one", async ({
      expect,
    }) => {
      const h = await boot();
      const user = await h.user();
      const browser = await h.signIn(user);
      await browser.addPasskey({ currentPassword: "Secret-123" });
      const [passkey] = (await browser.list()).items;

      // /users/me/identities neither lists the passkey nor unlinks it.
      const identities = await browser.call("GET", "/api/users/me/identities");
      expect(identities.body.map((it: any) => it.provider)).toEqual([
        "credentials",
      ]);
      expect(
        (await browser.call("DELETE", `/api/users/me/identities/${passkey.id}`))
          .status,
      ).toBe(404);

      // The password may go, since the passkey is a way in, but only on
      // proof of the password itself, which the unlink route does not take.
      const unproven = await browser.call(
        "DELETE",
        `/api/users/me/identities/${identities.body[0].id}`,
      );
      expect(unproven.status).toBe(400);
      const unlinked = await browser.call("DELETE", "/api/users/me/password", {
        currentPassword: "Secret-123",
      });
      expect(unlinked.status).toBe(200);

      // Now the passkey is the last one.
      const proof = await browser.stepUp();
      const last = await browser.call(
        "DELETE",
        `/api/users/me/passkeys/${passkey.id}`,
        { proof: { assertion: proof } },
      );
      expect(last.body.name).toBe("LAST_SIGN_IN_METHOD");
    });

    it("renames and removes only the caller's own passkeys", async ({
      expect,
    }) => {
      const h = await boot();
      const alice = await h.signIn(await h.user());
      await alice.addPasskey({ currentPassword: "Secret-123" });
      const [passkey] = (await alice.list()).items;
      const bob = await h.signIn(await h.user());

      expect(
        (
          await bob.call("PATCH", `/api/users/me/passkeys/${passkey.id}`, {
            name: "Mine now",
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await bob.call("DELETE", `/api/users/me/passkeys/${passkey.id}`, {
            proof: { currentPassword: "Secret-123" },
          })
        ).status,
      ).toBe(404);

      await alice.call("PATCH", `/api/users/me/passkeys/${passkey.id}`, {
        name: "Work laptop",
      });
      expect((await alice.list()).items[0].name).toBe("Work laptop");

      const wrong = await alice.call(
        "DELETE",
        `/api/users/me/passkeys/${passkey.id}`,
        { proof: { currentPassword: "nope" } },
      );
      expect(wrong.body.name).toBe("PASSKEY_PASSWORD_PROOF");
      const removed = await alice.call(
        "DELETE",
        `/api/users/me/passkeys/${passkey.id}`,
        { proof: { currentPassword: "Secret-123" } },
      );
      expect(removed.status).toBe(200);
      expect((await alice.list()).items).toHaveLength(0);
    });

    it("refuses enrolment on a realm with passkeys off, and still lists", async ({
      expect,
    }) => {
      const h = await boot({ settings: { signIn: ["password"] } });
      const browser = await h.signIn(await h.user());

      const refused = await browser.call(
        "POST",
        "/api/users/me/passkeys/options",
      );
      expect(refused.body.name).toBe("PASSKEYS_DISABLED");
      expect((await browser.list()).items).toEqual([]);
    });

    it("caps an account at ten passkeys", async ({ expect }) => {
      const h = await boot();
      const user = await h.user();
      const browser = await h.signIn(user);
      const cap = h.alepha.inject(PasskeyService).maxPerUser;
      for (let i = 0; i < cap; i++) {
        await h.realm.identityRepository().create({
          userId: user.id,
          provider: "passkey",
          providerUserId: `cap-${i}-${user.id}`,
          providerData: { rpId: "localhost", name: `#${i}`, transports: [] },
        });
      }
      const refused = await browser.call(
        "POST",
        "/api/users/me/passkeys/options",
      );
      expect(refused.body.name).toBe("PASSKEY_LIMIT");
    });

    it("refuses a credential another account already enrolled", async ({
      expect,
    }) => {
      const h = await boot();
      const browser = await h.signIn(await h.user(), { dropPassword: true });
      const other = await h.user();
      const options = await browser.call(
        "POST",
        "/api/users/me/passkeys/options",
      );
      const credential = await h.device.create(options.body);
      await h.realm.identityRepository().create({
        userId: other.id,
        provider: "passkey",
        providerUserId: credential.id,
        providerData: {},
      });
      const conflict = await browser.call("POST", "/api/users/me/passkeys", {
        credential,
      });
      expect(conflict.status).toBe(409);
      expect(conflict.body.name).toBe("PASSKEY_CONFLICT");
    });
  },
);

describe("alepha/api/users - PasskeyService.authenticate", () => {
  it("refuses a passkey whose owner belongs to another realm", async ({
    expect,
  }) => {
    const h = await PasskeyHarness.boot({ secondRealm: "staff" });
    const browser = await h.signIn(await h.user(), { dropPassword: true });
    await browser.addPasskey();
    const service = h.alepha.inject(PasskeyService);
    const url = new URL(h.hostname);
    const rp = {
      rpId: url.hostname,
      name: "x",
      origin: { host: url.host },
    };
    const challenge = "c3RhZmYtcmVhbG0";
    const assertion = await h.device.get({ challenge, rpId: url.hostname });

    // Same credential, asked for in the other realm: identities carry no
    // realm, so the owner's realm decides.
    await expect(
      service.authenticate(assertion, { realm: "staff", challenge, rp }),
    ).rejects.toThrow("Passkey of another realm");
    const ok = await service.authenticate(
      await h.device.get({ challenge, rpId: url.hostname }),
      { challenge, rp },
    );
    expect(ok.user.id).toBe(browser.userId);
  });
});

describe("alepha/api/users - passkey settings", () => {
  it("reads a stored settings parameter with no signIn key as password only", async ({
    expect,
  }) => {
    const h = await PasskeyHarness.boot({
      settings: { signIn: ["password"] },
      features: { parameters: true },
    });
    const realm = h.realm.getRealm();
    const current = await realm.getSettings();
    const { signIn: _, ...stored } = current;
    await realm.settingsParameter!.set(stored as never);
    expect(h.realm.signInMethods(await realm.getSettings())).toEqual([
      "password",
    ]);

    const browser = await h.signIn(await h.user());
    expect(
      (await browser.call("POST", "/api/users/me/passkeys/options")).body.name,
    ).toBe("PASSKEYS_DISABLED");
  });

  it("keeps passkeyRelyingParty out of the public realm config", async ({
    expect,
  }) => {
    const h = await PasskeyHarness.boot({
      settings: {
        passkeyRelyingParty: {
          id: "example.test",
          origins: ["https://example.test"],
        },
      },
    });
    // What `/realms/config` serializes the settings through.
    const settings = h.alepha.codec.encode(
      publicRealmSettingsSchema,
      h.realm.getRealm().settings,
    ) as Record<string, unknown>;
    expect(settings.signIn).toEqual(["password", "passkey"]);
    expect(settings.passkeyRelyingParty).toBeUndefined();
    expect(h.realm.getRealm().settings.passkeyRelyingParty?.id).toBe(
      "example.test",
    );
  });

  it("audits add, rename and remove, and emails on add and remove only", async ({
    expect,
  }) => {
    const h = await PasskeyHarness.boot({ features: { notifications: true } });
    const browser = await h.signIn(await h.user());
    await browser.addPasskey({ currentPassword: "Secret-123" });
    const [passkey] = (await browser.list()).items;
    await browser.call("PATCH", `/api/users/me/passkeys/${passkey.id}`, {
      name: "Renamed",
    });
    await browser.call("DELETE", `/api/users/me/passkeys/${passkey.id}`, {
      proof: { currentPassword: "Secret-123" },
    });

    await expect.poll(() => h.email.records.length).toBe(2);
    const subjects = h.email.records
      .map((it: any) => String(it.subject))
      .sort((a, b) => a.localeCompare(b));
    expect(subjects).toEqual([
      "A passkey was added to your account",
      "A passkey was removed from your account",
    ]);
    expect(String(h.email.records[0].body)).toContain("Laptop");
  });
});
