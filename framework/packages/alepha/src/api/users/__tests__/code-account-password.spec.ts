import { AlephaError } from "alepha";
import { describe, it } from "vitest";

import { CodeHarness } from "./codeHarness.ts";

/**
 * An account a code created has no password. It may set a first one where
 * the realm lists `"password"` in `signIn`, and may not where it does not;
 * changing one is refused there too, and removing one stays allowed.
 */
describe("alepha/api/users - password actions follow signIn", () => {
  const signedInByCode = async (h: CodeHarness, email: string) => {
    const browser = h.browser();
    await browser.call("POST", "/_auth/code", { email });
    const verified = await browser.call("POST", "/_auth/code/verify", {
      code: h.codeFor(email),
    });
    if (verified.status !== 200) {
      throw new AlephaError(`code sign-in failed: ${verified.status}`);
    }
    return browser;
  };

  it("lets an account a code created set a first password on a code and password realm, then sign in with it", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({
      settings: { signIn: ["code", "password"] },
    });
    const email = "first@example.test";
    const browser = await signedInByCode(h, email);

    const set = await browser.call(
      "POST",
      "/api/users/me/identities/password",
      {
        password: "Secret-123",
      },
    );
    expect(set.status).toBe(200);

    const login = await h
      .browser()
      .call("POST", "/_auth/token?provider=credentials", {
        username: email,
        password: "Secret-123",
      });
    expect(login.status).toBe(200);
  });

  it("refuses a first password on a code-only realm", async ({ expect }) => {
    const h = await CodeHarness.boot({ settings: { signIn: ["code"] } });
    const email = "codeonly@example.test";
    const browser = await signedInByCode(h, email);

    const set = await browser.call(
      "POST",
      "/api/users/me/identities/password",
      {
        password: "Secret-123",
      },
    );
    expect(set.status).toBe(400);
    expect(set.body.message).toBe("This realm does not use passwords");
    const [user] = await h.usersWith(email);
    expect(
      await h.realm
        .identityRepository()
        .findMany({ where: { userId: { eq: user!.id } } }),
    ).toHaveLength(0);
  });

  it("refuses a change on a code-only realm, and still removes a password from before", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({ settings: { signIn: ["code"] } });
    const known = await h.user();
    const browser = await signedInByCode(h, known.email);

    const change = await browser.call("POST", "/api/users/me/password", {
      currentPassword: "Secret-123",
      newPassword: "Other-456",
    });
    expect(change.status).toBe(400);
    expect(change.body.message).toBe("This realm does not use passwords");

    // The email code is not a way in for the "last way in" guard: with
    // nothing else, the password stays.
    const lastWayIn = await browser.call("DELETE", "/api/users/me/password", {
      currentPassword: "Secret-123",
    });
    expect(lastWayIn.status).toBe(400);

    await h.realm.identityRepository().create({
      provider: "google",
      providerUserId: "google-sub",
      userId: known.id,
    });
    const removed = await browser.call("DELETE", "/api/users/me/password", {
      currentPassword: "Secret-123",
    });
    expect(removed.status).toBe(200);
  });
});
