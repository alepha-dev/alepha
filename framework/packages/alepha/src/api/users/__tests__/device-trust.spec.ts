import { AlephaError } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { describe, it } from "vitest";

import { RealmProvider } from "../providers/RealmProvider.ts";
import { MfaService } from "../services/MfaService.ts";
import { TotpService } from "../services/TotpService.ts";
import { type CodeBrowser, CodeHarness } from "./codeHarness.ts";
import { PasskeyHarness } from "./passkeyHarness.ts";

/**
 * Device trust: a right password from a device the account has not
 * confirmed clears an email code before the session opens, and the passed
 * code trusts the device.
 */
describe("alepha/api/users - device trust", () => {
  const password = (browser: CodeBrowser, username: string) =>
    browser.call("POST", "/_auth/token?provider=credentials", {
      username,
      password: "Secret-123",
    });

  /**
   * The code of the latest second-factor mail to this address.
   */
  const mfaCode = (h: CodeHarness, email: string): string => {
    const mail = h
      .mailsTo(email)
      .findLast((it) => it.subject === "Your sign-in code");
    const code = /(\d{6})/.exec(String(mail?.body ?? ""))?.[1];
    if (!code) {
      throw new AlephaError(`No confirmation code sent to ${email}`);
    }
    return code;
  };

  it("asks a new device for an email code, and the passed code trusts it", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({ settings: { deviceTrust: true } });
    const known = await h.user();
    const browser = h.browser();

    const first = await password(browser, known.email);
    expect(first.status).toBe(401);
    expect(first.body.name).toBe("MFA_REQUIRED");
    expect(first.body.data).toMatchObject({
      methods: ["emailCode"],
      deviceTrust: true,
      passkey: false,
    });
    await expect.poll(() => h.mailsTo(known.email).length).toBe(1);
    expect(
      [...browser.jar.keys()].some((it) => it.endsWith("deviceTrust")),
    ).toBe(false);

    const wrong = await browser.call("POST", "/_auth/mfa", {
      challenge: first.body.data.challenge,
      code: "000000",
    });
    expect(wrong.status).toBe(401);

    const passed = await browser.call("POST", "/_auth/mfa", {
      challenge: first.body.data.challenge,
      code: mfaCode(h, known.email),
    });
    expect(passed.status).toBe(200);
    expect(passed.body.access_token).toBeTruthy();
    expect(
      [...browser.jar.keys()].some((it) => it.endsWith("deviceTrust")),
    ).toBe(true);

    // The same device signs in on the password alone, the next time.
    const again = await password(browser, known.email);
    expect(again.status).toBe(200);
    expect(h.mailsTo(known.email)).toHaveLength(1);

    // Another device is asked again.
    const other = await password(h.browser(), known.email);
    expect(other.status).toBe(401);
    expect(other.body.data.deviceTrust).toBe(true);
  });

  it("sends a second device its own code at once, the first one spent", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({ settings: { deviceTrust: true } });
    const known = await h.user();

    const laptop = h.browser();
    const first = await password(laptop, known.email);
    await expect.poll(() => h.mailsTo(known.email).length).toBe(1);
    const firstCode = mfaCode(h, known.email);
    expect(
      (
        await laptop.call("POST", "/_auth/mfa", {
          challenge: first.body.data.challenge,
          code: firstCode,
        })
      ).status,
    ).toBe(200);

    // Within the code cooldown: the spent code holds nothing back.
    const phone = h.browser();
    const second = await password(phone, known.email);
    expect(second.status).toBe(401);
    await expect.poll(() => h.mailsTo(known.email).length).toBe(2);
    const secondCode = mfaCode(h, known.email);
    const passed = await phone.call("POST", "/_auth/mfa", {
      challenge: second.body.data.challenge,
      code: secondCode,
    });
    expect(passed.status).toBe(200);
  });

  it("trusts a device for one account only, and for deviceTrustDays", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({
      settings: { deviceTrust: true, deviceTrustDays: 2 },
    });
    const ada = await h.user();
    const lin = await h.user();
    const browser = h.browser();

    const challenged = await password(browser, ada.email);
    await expect.poll(() => h.mailsTo(ada.email).length).toBe(1);
    await browser.call("POST", "/_auth/mfa", {
      challenge: challenged.body.data.challenge,
      code: mfaCode(h, ada.email),
    });

    expect((await password(browser, lin.email)).status).toBe(401);
    expect((await password(browser, ada.email)).status).toBe(200);

    await h.alepha.inject(DateTimeProvider).travel([3, "days"]);
    const expired = await password(browser, ada.email);
    expect(expired.status).toBe(401);
    expect(expired.body.data.deviceTrust).toBe(true);
  });

  it("asks nothing more of an account that clears a second factor", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({
      settings: {
        deviceTrust: true,
        mfa: { totp: "optional", emailCode: "disabled" },
      },
    });
    const known = await h.user();
    const mfa = h.alepha.inject(MfaService);
    const totp = h.alepha.inject(TotpService);
    const enrollment = await mfa.beginTotpEnrollment(known.id);
    await mfa.activateTotp(
      known.id,
      totp.codeForCounter(enrollment.secret, totp.currentStep()),
    );

    const challenged = await password(h.browser(), known.email);
    expect(challenged.status).toBe(401);
    expect(challenged.body.data.methods).toEqual(["totp"]);
    expect(challenged.body.data.deviceTrust).toBeUndefined();
    expect(h.mailsTo(known.email)).toHaveLength(0);
  });

  it("lets an account without email through on its password", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({
      settings: { deviceTrust: true, username: "optional" },
    });
    const known = await h.user();
    await h.realm
      .userRepository()
      .updateById(known.id, { email: null, username: "noemail" });

    const signedIn = await password(h.browser(), "noemail");
    expect(signedIn.status).toBe(200);
  });

  it("leaves the code and the passwords of a realm without it alone", async ({
    expect,
  }) => {
    const off = await CodeHarness.boot();
    const known = await off.user();
    expect((await password(off.browser(), known.email)).status).toBe(200);

    const h = await CodeHarness.boot({ settings: { deviceTrust: true } });
    const codeUser = await h.user();
    const browser = h.browser();
    await browser.call("POST", "/_auth/code", { email: codeUser.email });
    const verified = await browser.call("POST", "/_auth/code/verify", {
      code: h.codeFor(codeUser.email),
    });
    expect(verified.status).toBe(200);
  });

  it("lets a passkey sign in with nothing more asked", async ({ expect }) => {
    const h = await PasskeyHarness.boot({
      features: { notifications: true },
    });
    const user = await h.user();
    const browser = await h.signIn(user);
    const added = await browser.addPasskey({ currentPassword: user.password });
    expect(added.status).toBe(200);
    // Turned on once the passkey is there: the enrolment signed in by
    // password, which device trust would have stopped.
    h.realm.getRealm().settings.deviceTrust = true;

    const byPassword = await h
      .anonymous()
      .call("POST", "/_auth/token?provider=credentials", {
        username: user.email,
        password: user.password,
      });
    expect(byPassword.body.data?.deviceTrust).toBe(true);

    const byPasskey = await h.anonymous().signInWithPasskey();
    expect(byPasskey.status).toBe(200);
    expect(byPasskey.body.user.id).toBe(user.id);
  });

  it("is refused at boot without notifications, or with email none", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot();
    const realms = h.alepha.inject(RealmProvider);
    expect(() =>
      realms.assertSignInSettings(
        "r",
        { deviceTrust: true, email: "required", signIn: ["password"] } as never,
        { notifications: false } as never,
      ),
    ).toThrow(/deviceTrust but features.notifications is off/);
    expect(() =>
      realms.assertSignInSettings(
        "r",
        { deviceTrust: true, email: "none", signIn: ["password"] } as never,
        { notifications: true } as never,
      ),
    ).toThrow(/deviceTrust but settings.email is "none"/);
  });
});
