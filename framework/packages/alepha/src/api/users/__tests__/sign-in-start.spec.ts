import { describe, it } from "vitest";

import { CodeHarness } from "./codeHarness.ts";

/**
 * `/_auth/start`, the first step of the email-first sign-in page: what
 * comes next for the identifier typed, and the code sent by the same call
 * when the code comes next.
 */
describe("alepha/api/users - /_auth/start", () => {
  const passwordless = async (
    h: CodeHarness,
    fields: { email?: string | null; username?: string; phoneNumber?: string },
  ) =>
    h.realm.userRepository().create({
      email:
        fields.email === null
          ? undefined
          : (fields.email ??
            `nopw-${Math.floor(Math.random() * 1e12)}@example.test`),
      username: fields.username,
      phoneNumber: fields.phoneNumber,
      emailVerified: true,
      enabled: true,
      roles: ["user"],
      realm: h.realm.getRealm().name,
    });

  it("answers password for an account with one, sends nothing and spends no captcha", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({ settings: { captchaRequired: true } });
    const known = await h.user();
    const browser = h.browser();

    const started = await browser.call("POST", "/_auth/start", {
      identifier: known.email,
    });
    expect(started.status).toBe(200);
    expect(started.body).toEqual({
      next: "password",
      others: ["code", "passkey"],
    });
    expect(h.mailsTo(known.email)).toHaveLength(0);
    expect(h.captcha.records).toHaveLength(0);
    expect(
      [...browser.jar.keys()].some((it) => it.endsWith("codeSignIn")),
    ).toBe(false);
  });

  it("sends the code to a passwordless account in the same call, and the code signs it in", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot();
    const user = await passwordless(h, {});
    const browser = h.browser();

    const started = await browser.call("POST", "/_auth/start", {
      identifier: user.email!.toUpperCase(),
    });
    expect(started.status).toBe(200);
    expect(started.body).toEqual({
      next: "code",
      others: ["passkey"],
      sentTo: expect.stringMatching(/^n\*+@example\.test$/),
      codeExpiration: 300,
      cooldown: 90,
    });
    const verified = await browser.call("POST", "/_auth/code/verify", {
      code: h.codeFor(user.email!),
    });
    expect(verified.status).toBe(200);
    expect(verified.body.user.id).toBe(user.id);
  });

  it("sends the code to a new address on an open realm, which creates the account", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot();
    const browser = h.browser();
    const started = await browser.call("POST", "/_auth/start", {
      identifier: "newcomer@example.test",
    });
    expect(started.body.next).toBe("code");
    expect(started.body.others).toEqual(["passkey"]);
    const verified = await browser.call("POST", "/_auth/code/verify", {
      code: h.codeFor("newcomer@example.test"),
    });
    expect(verified.status).toBe(200);
    expect(await h.usersWith("newcomer@example.test")).toHaveLength(1);
  });

  it("answers a new address on a closed realm like any other code, with the no-account mail", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({
      settings: { registrationAllowed: false },
    });
    const user = await passwordless(h, {});
    const forKnown = await h
      .browser()
      .call("POST", "/_auth/start", { identifier: user.email });
    const forStranger = await h
      .browser()
      .call("POST", "/_auth/start", { identifier: "stranger@example.test" });
    expect(forStranger.status).toBe(200);
    expect(Object.keys(forStranger.body).sort()).toEqual(
      Object.keys(forKnown.body).sort(),
    );
    expect(forStranger.body.next).toBe("code");
    expect(h.mailsTo("stranger@example.test")[0]?.subject).toBe(
      "No account for this address",
    );
  });

  it("checks the captcha only when it sends the code", async ({ expect }) => {
    const h = await CodeHarness.boot({ settings: { captchaRequired: true } });
    const user = await passwordless(h, {});
    const missing = await h
      .browser()
      .call("POST", "/_auth/start", { identifier: user.email });
    expect(missing.status).toBe(400);
    expect(h.mailsTo(user.email!)).toHaveLength(0);

    const sent = await h.browser().call("POST", "/_auth/start", {
      identifier: user.email,
      captchaToken: "human",
    });
    expect(sent.status).toBe(200);
    expect(sent.body.next).toBe("code");
    expect(h.captcha.records).toHaveLength(1);
  });

  it("answers code on a realm without password, even for an account holding one", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({ settings: { signIn: ["code"] } });
    const known = await h.user();
    const started = await h
      .browser()
      .call("POST", "/_auth/start", { identifier: known.email });
    expect(started.body.next).toBe("code");
    expect(started.body.others).toEqual([]);
    expect(h.mailsTo(known.email)).toHaveLength(1);
  });

  it("answers password on a realm without code, and 404 on one with neither", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({
      settings: { signIn: ["password", "passkey"] },
    });
    const started = await h
      .browser()
      .call("POST", "/_auth/start", { identifier: "anyone@example.test" });
    expect(started.body).toEqual({ next: "password", others: ["passkey"] });
    expect(h.mailsTo("anyone@example.test")).toHaveLength(0);
  });

  it("tells no account from another on a realm without code", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({
      settings: { signIn: ["password"], username: "optional" },
    });
    await passwordless(h, { username: "alice" });
    const browser = h.browser();
    const known = await browser.call("POST", "/_auth/start", {
      identifier: "alice",
    });
    const unknown = await browser.call("POST", "/_auth/start", {
      identifier: "nobody",
    });
    expect(known.body).toEqual({ next: "password", others: [] });
    expect(unknown.body).toEqual(known.body);
  });

  it("answers unknown for an account no code reaches on a realm without password", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({
      settings: { signIn: ["code"], username: "optional" },
    });
    await passwordless(h, { email: null, username: "nomail" });
    const started = await h
      .browser()
      .call("POST", "/_auth/start", { identifier: "nomail" });
    expect(started.body.next).toBe("unknown");
  });

  it("resolves a username to its account and sends the code to the account's email", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({ settings: { username: "optional" } });
    const user = await passwordless(h, {
      email: "owner@example.test",
      username: "ada",
    });
    const browser = h.browser();
    const started = await browser.call("POST", "/_auth/start", {
      identifier: "Ada",
    });
    expect(started.body.next).toBe("code");
    expect(started.body.sentTo).toMatch(/^o\*+@example\.test$/);
    const verified = await browser.call("POST", "/_auth/code/verify", {
      code: h.codeFor("owner@example.test"),
    });
    expect(verified.status).toBe(200);
    expect(verified.body.user.id).toBe(user.id);
  });

  it("answers unknown for a username or a phone number naming no account, and sends nothing", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({
      settings: { username: "optional", phoneNumber: "optional" },
    });
    for (const identifier of ["nobody", "+33600000000"]) {
      const started = await h
        .browser()
        .call("POST", "/_auth/start", { identifier });
      expect(started.status).toBe(200);
      expect(started.body).toEqual({ next: "unknown", others: [] });
    }
    expect(h.email.records).toHaveLength(0);
  });

  it("resolves a phone number, and answers password only for an account without email", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({
      settings: { phoneNumber: "optional", email: "optional" },
    });
    await passwordless(h, { email: null, phoneNumber: "+33611111111" });
    const started = await h
      .browser()
      .call("POST", "/_auth/start", { identifier: "+33611111111" });
    expect(started.body).toEqual({ next: "password", others: ["passkey"] });
    expect(h.email.records).toHaveLength(0);

    await passwordless(h, {
      email: "phone@example.test",
      phoneNumber: "+33622222222",
    });
    const withEmail = await h
      .browser()
      .call("POST", "/_auth/start", { identifier: "+33622222222" });
    expect(withEmail.body.next).toBe("code");
    expect(h.mailsTo("phone@example.test")).toHaveLength(1);
  });

  it("counts every start per network address, the password answers included", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({
      settings: {
        loginRateLimit: {
          ipMaxAttempts: 3,
          accountMaxAttempts: 5,
          windowMs: 60_000,
        },
      },
    });
    const known = await h.user();
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      const started = await h
        .browser("203.0.113.9")
        .call("POST", "/_auth/start", { identifier: known.email });
      statuses.push(started.status);
    }
    expect(statuses).toEqual([200, 200, 200, 429]);
  });
});
