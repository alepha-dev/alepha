import { DateTimeProvider } from "alepha/datetime";
import { describe, it } from "vitest";

import { MfaService } from "../services/MfaService.ts";
import { TotpService } from "../services/TotpService.ts";
import { CodeHarness } from "./codeHarness.ts";

describe("alepha/api/users - sign in by email code", () => {
  it("signs a known address in, with the code in the mail's subject", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot();
    const known = await h.user();
    const browser = h.browser();

    const sent = await browser.call("POST", "/_auth/code", {
      email: known.email,
    });
    expect(sent.status).toBe(200);
    expect(sent.body).toEqual({
      sentTo: expect.stringMatching(/^c\*+@example\.test$/),
      codeExpiration: 300,
      cooldown: 90,
    });
    const attempt = () =>
      [...browser.jar.keys()].filter((it) => it.endsWith("codeSignIn"));
    expect(attempt()).toHaveLength(1);
    const code = h.codeFor(known.email);

    const verified = await browser.call("POST", "/_auth/code/verify", {
      code,
    });
    expect(verified.status).toBe(200);
    expect(verified.body.access_token).toBeTruthy();
    expect(verified.body.provider).toBe("code");
    expect(verified.body.user.id).toBe(known.id);
    // The attempt is over.
    expect(attempt()).toHaveLength(0);
  });

  it("refuses a wrong code with the error of every refusal, and keeps the attempt", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot();
    const known = await h.user();
    const browser = h.browser();
    await browser.call("POST", "/_auth/code", { email: known.email });

    const wrong = await browser.call("POST", "/_auth/code/verify", {
      code: "000000",
    });
    expect(wrong.status).toBe(401);
    expect(wrong.body.name).toBe("INVALID_CREDENTIALS");

    const right = await browser.call("POST", "/_auth/code/verify", {
      code: h.codeFor(known.email),
    });
    expect(right.status).toBe(200);
  });

  it("finds an account whose address was stored with capitals, and creates no second one", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot();
    const known = await h.user({ email: "Mixed.Case@Example.test" });
    const browser = h.browser();
    await browser.call("POST", "/_auth/code", {
      email: "mixed.case@example.test",
    });
    const verified = await browser.call("POST", "/_auth/code/verify", {
      code: h.codeFor("mixed.case@example.test"),
    });
    expect(verified.status).toBe(200);
    expect(verified.body.user.id).toBe(known.id);
    expect(
      await h.realm.userRepository().findMany({
        where: { email: { eqInsensitive: "mixed.case@example.test" } },
      }),
    ).toHaveLength(1);
  });

  it("refuses a code used once already, even through a fresh attempt", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot();
    const known = await h.user();
    const victim = h.browser();
    await victim.call("POST", "/_auth/code", { email: known.email });
    const code = h.codeFor(known.email);
    expect(
      (await victim.call("POST", "/_auth/code/verify", { code })).status,
    ).toBe(200);

    // Within the cooldown: no new code, but an attempt for that address.
    const attacker = h.browser();
    await attacker.call("POST", "/_auth/code", { email: known.email });
    const replay = await attacker.call("POST", "/_auth/code/verify", { code });
    expect(replay.status).toBe(401);
  });

  it("refuses a verify with no started attempt", async ({ expect }) => {
    const h = await CodeHarness.boot();
    const known = await h.user();
    await h.browser().call("POST", "/_auth/code", { email: known.email });

    // Another browser, which never asked: the address is not its to name.
    const other = await h
      .browser()
      .call("POST", "/_auth/code/verify", { code: h.codeFor(known.email) });
    expect(other.status).toBe(401);
    expect(other.body.name).toBe("INVALID_CREDENTIALS");
  });

  it("creates the account of an unknown address on an open realm, verified", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({ settings: { username: "email" } });
    const browser = h.browser();
    const email = "newcomer@example.test";

    await browser.call("POST", "/_auth/code", {
      email: "Newcomer@Example.test",
    });
    expect(await h.usersWith(email)).toHaveLength(0);

    const verified = await browser.call("POST", "/_auth/code/verify", {
      code: h.codeFor(email),
    });
    expect(verified.status).toBe(200);

    const [user] = await h.usersWith(email);
    expect(user).toMatchObject({
      email,
      emailVerified: true,
      username: "newcomer",
      roles: ["user"],
    });
    expect(verified.body.user.id).toBe(user!.id);
    // No password: the account has no identity row at all.
    expect(
      await h.realm
        .identityRepository()
        .findMany({ where: { userId: { eq: user!.id } } }),
    ).toHaveLength(0);
  });

  it("sends the no-account mail and no code to an unknown address on a closed realm, with the same answer", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({
      settings: { registrationAllowed: false },
    });
    const known = await h.user();
    const stranger = "stranger@example.test";

    const forKnown = await h
      .browser()
      .call("POST", "/_auth/code", { email: known.email });
    const browser = h.browser();
    const forStranger = await browser.call("POST", "/_auth/code", {
      email: stranger,
    });
    expect(forStranger.status).toBe(forKnown.status);
    expect(Object.keys(forStranger.body).sort()).toEqual(
      Object.keys(forKnown.body).sort(),
    );
    expect(forStranger.body.codeExpiration).toBe(forKnown.body.codeExpiration);
    expect(forStranger.body.cooldown).toBe(forKnown.body.cooldown);

    const [mail] = h.mailsTo(stranger);
    expect(mail?.subject).toBe("No account for this address");
    expect(mail?.body).not.toMatch(/\d{6}/);

    // Whatever is typed, nothing is created.
    const guessed = await browser.call("POST", "/_auth/code/verify", {
      code: "123456",
    });
    expect(guessed.status).toBe(401);
    expect(await h.usersWith(stranger)).toHaveLength(0);
  });

  it("names the app in the subjects when the realm has a display name", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({
      settings: { displayName: "Acme", registrationAllowed: false },
    });
    const known = await h.user();
    await h.browser().call("POST", "/_auth/code", { email: known.email });
    await h
      .browser()
      .call("POST", "/_auth/code", { email: "nobody@example.test" });

    expect(h.mailsTo(known.email)[0]?.subject).toMatch(
      /^\d{6} is your Acme code$/,
    );
    expect(h.mailsTo("nobody@example.test")[0]?.subject).toBe(
      "No Acme account for this address",
    );
    // Signed with the app's name, the code box in line with the text.
    const body = h.mailsTo(known.email)[0]?.body ?? "";
    expect(body).toContain("The Acme team");
    expect(body).not.toContain("text-align: center");
    expect(h.mailsTo("nobody@example.test")[0]?.body).toContain(
      "The Acme team",
    );
  });

  it("lets an adminEmails address into a closed realm, as an administrator", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({
      settings: {
        registrationAllowed: false,
        verifyEmailRequired: true,
        adminEmails: ["boss@example.test"],
      },
    });
    const browser = h.browser();
    await browser.call("POST", "/_auth/code", { email: "boss@example.test" });
    const verified = await browser.call("POST", "/_auth/code/verify", {
      code: h.codeFor("boss@example.test"),
    });
    expect(verified.status).toBe(200);
    const [user] = await h.usersWith("boss@example.test");
    expect(user?.roles).toContain("admin");
  });

  it("lets an address the app pre-authorizes into a closed realm, asked at send and at verify", async ({
    expect,
  }) => {
    const asked: Array<{ method: string; emailVerified?: boolean }> = [];
    const h = await CodeHarness.boot({
      settings: { registrationAllowed: false },
      isPreAuthorized: (context) => {
        asked.push({
          method: context.method,
          emailVerified: context.emailVerified,
        });
        return context.email === "invited@example.test";
      },
    });

    const browser = h.browser();
    await browser.call("POST", "/_auth/code", {
      email: "invited@example.test",
    });
    const verified = await browser.call("POST", "/_auth/code/verify", {
      code: h.codeFor("invited@example.test"),
    });
    expect(verified.status).toBe(200);
    expect(await h.usersWith("invited@example.test")).toHaveLength(1);
    expect(asked).toEqual([
      { method: "code", emailVerified: undefined },
      { method: "code", emailVerified: true },
    ]);

    await h
      .browser()
      .call("POST", "/_auth/code", { email: "uninvited@example.test" });
    expect(h.mailsTo("uninvited@example.test")[0]?.subject).toBe(
      "No account for this address",
    );
  });

  it("sends nothing to a disabled account, and does not sign it in", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot();
    const disabled = await h.user({ enabled: false });
    const browser = h.browser();
    const sent = await browser.call("POST", "/_auth/code", {
      email: disabled.email,
    });
    expect(sent.status).toBe(200);
    expect(h.mailsTo(disabled.email)).toHaveLength(0);

    const guessed = await browser.call("POST", "/_auth/code/verify", {
      code: "123456",
    });
    expect(guessed.status).toBe(401);
  });

  it("answers within the cooldown without sending, with what is left of it", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot();
    const known = await h.user();
    const browser = h.browser();
    h.alepha.inject(DateTimeProvider).pause();

    await browser.call("POST", "/_auth/code", { email: known.email });
    await h.alepha.inject(DateTimeProvider).travel([30, "seconds"]);
    const again = await browser.call("POST", "/_auth/code/resend");
    expect(again.status).toBe(200);
    expect(again.body.cooldown).toBe(60);
    expect(again.body.codeExpiration).toBe(270);
    expect(h.mailsTo(known.email)).toHaveLength(1);

    await h.alepha.inject(DateTimeProvider).travel([61, "seconds"]);
    const later = await browser.call("POST", "/_auth/code/resend");
    expect(later.body.cooldown).toBe(90);
    expect(h.mailsTo(known.email)).toHaveLength(2);
  });

  it("refuses an expired code, and resends a new one without the address again", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({ settings: { captchaRequired: true } });
    const known = await h.user();
    const browser = h.browser();
    const dateTime = h.alepha.inject(DateTimeProvider);
    dateTime.pause();
    await browser.call("POST", "/_auth/code", {
      email: known.email,
      captchaToken: "ok",
    });
    const expired = h.codeFor(known.email);

    await dateTime.travel([20, "minutes"]);
    const late = await browser.call("POST", "/_auth/code/verify", {
      code: expired,
    });
    expect(late.status).toBe(401);
    // The error of every refusal, which says nothing of the expiry.
    const wrong = await browser.call("POST", "/_auth/code/verify", {
      code: expired === "000000" ? "000001" : "000000",
    });
    expect(wrong.status).toBe(401);
    expect(late.body.name).toBe(wrong.body.name);
    expect(late.body.message).toBe(wrong.body.message);

    const again = await browser.call("POST", "/_auth/code/resend");
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ codeExpiration: 300, cooldown: 90 });
    expect(h.mailsTo(known.email)).toHaveLength(2);

    const verified = await browser.call("POST", "/_auth/code/verify", {
      code: h.codeFor(known.email),
    });
    expect(verified.status).toBe(200);
    expect(verified.body.user.id).toBe(known.id);
  });

  it("ends the attempt half an hour after its code", async ({ expect }) => {
    const h = await CodeHarness.boot();
    const known = await h.user();
    const browser = h.browser();
    const dateTime = h.alepha.inject(DateTimeProvider);
    dateTime.pause();
    await browser.call("POST", "/_auth/code", { email: known.email });

    await dateTime.travel([36, "minutes"]);
    const resend = await browser.call("POST", "/_auth/code/resend");
    expect(resend.status).toBe(400);
    expect(h.mailsTo(known.email)).toHaveLength(1);
  });

  it("answers past the daily cap without sending", async ({ expect }) => {
    const h = await CodeHarness.boot();
    const known = await h.user();
    const browser = h.browser();
    const dateTime = h.alepha.inject(DateTimeProvider);
    // The cap counts the requests since local midnight, and the walk below
    // spans about 15 minutes: started after 23:44 it crossed midnight, the
    // count reset and an 11th mail went out. Within an hour of midnight,
    // start it just after midnight instead, so the walk stays in one day.
    const start = dateTime.pause();
    const minutesLeft = start.endOf("day").diff(start, "minutes");
    if (minutesLeft < 60) {
      await dateTime.travel([minutesLeft + 1, "minutes"]);
    }
    for (let i = 0; i < 10; i++) {
      await browser.call("POST", "/_auth/code/resend").then(async (it) => {
        if (it.status === 400) {
          await browser.call("POST", "/_auth/code", { email: known.email });
        }
      });
      await dateTime.travel([91, "seconds"]);
    }
    expect(h.mailsTo(known.email)).toHaveLength(10);

    const capped = await browser.call("POST", "/_auth/code/resend");
    expect(capped.status).toBe(200);
    expect(h.mailsTo(known.email)).toHaveLength(10);
  });

  it("refuses a resend with no started attempt", async ({ expect }) => {
    const h = await CodeHarness.boot();
    const resend = await h.browser().call("POST", "/_auth/code/resend");
    expect(resend.status).toBe(400);
  });

  it("asks a captcha on the send, and not on the resend", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({ settings: { captchaRequired: true } });
    const known = await h.user();
    const browser = h.browser();

    const without = await browser.call("POST", "/_auth/code", {
      email: known.email,
    });
    expect(without.status).toBe(400);
    expect(h.mailsTo(known.email)).toHaveLength(0);

    const withToken = await browser.call("POST", "/_auth/code", {
      email: known.email,
      captchaToken: "solved",
    });
    expect(withToken.status).toBe(200);
    expect(h.captcha.records.map((it) => it.token)).toEqual(["solved"]);

    const resend = await browser.call("POST", "/_auth/code/resend");
    expect(resend.status).toBe(200);
    expect(h.captcha.records).toHaveLength(1);

    h.captcha.reject();
    const refused = await h.browser().call("POST", "/_auth/code", {
      email: known.email,
      captchaToken: "bot",
    });
    expect(refused.status).toBe(400);
  });

  it("bounds the sends from one address", async ({ expect }) => {
    const h = await CodeHarness.boot({
      settings: {
        loginRateLimit: {
          ipMaxAttempts: 3,
          accountMaxAttempts: 5,
          windowMs: 60_000,
        },
      },
    });
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      const sent = await h
        .browser()
        .call("POST", "/_auth/code", { email: `walk-${i}@example.test` });
      statuses.push(sent.status);
    }
    expect(statuses).toEqual([200, 200, 200, 429]);
  });

  it("answers 404 on a realm that does not sign in by code", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({
      settings: { signIn: ["password", "passkey"] },
    });
    const known = await h.user();
    const sent = await h
      .browser()
      .call("POST", "/_auth/code", { email: known.email });
    expect(sent.status).toBe(404);
    expect(h.email.records).toHaveLength(0);
  });

  it("challenges a TOTP after the code, as after a password", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({
      settings: { mfa: { totp: "optional", emailCode: "disabled" } },
    });
    const known = await h.user();
    const mfa = h.alepha.inject(MfaService);
    const totp = h.alepha.inject(TotpService);
    const enrollment = await mfa.beginTotpEnrollment(known.id);
    await mfa.activateTotp(
      known.id,
      totp.codeForCounter(enrollment.secret, totp.currentStep()),
    );

    const browser = h.browser();
    await browser.call("POST", "/_auth/code", { email: known.email });
    const step = await browser.call("POST", "/_auth/code/verify", {
      code: h.codeFor(known.email),
    });
    expect(step.status).toBe(401);
    expect(step.body.name).toBe("MFA_REQUIRED");
    expect(step.body.data.methods).toEqual(["totp"]);

    const done = await browser.call("POST", "/_auth/mfa", {
      challenge: step.body.data.challenge,
      code: totp.codeForCounter(enrollment.secret, totp.currentStep() + 1),
    });
    expect(done.status).toBe(200);
    expect(done.body.provider).toBe("code");
  });

  it("never asks an email-code second factor after a code sign-in", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({
      settings: { mfa: { totp: "disabled", emailCode: "optional" } },
    });
    const known = await h.user();
    const browser = h.browser();
    await browser.call("POST", "/_auth/code", { email: known.email });
    const verified = await browser.call("POST", "/_auth/code/verify", {
      code: h.codeFor(known.email),
    });
    expect(verified.status).toBe(200);
    expect(verified.body.access_token).toBeTruthy();
  });

  it("keeps the session a code minted on the next request", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot();
    const known = await h.user();
    const browser = h.browser();
    await browser.call("POST", "/_auth/code", { email: known.email });
    await browser.call("POST", "/_auth/code/verify", {
      code: h.codeFor(known.email),
    });
    const me = await browser.call("GET", "/_auth/userinfo");
    expect(me.status).toBe(200);
    expect(me.body.user?.id).toBe(known.id);
  });
});
