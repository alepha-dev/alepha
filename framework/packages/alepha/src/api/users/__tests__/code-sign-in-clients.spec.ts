import { ApiKeyService } from "alepha/api/keys";
import { DateTimeProvider } from "alepha/datetime";
import { describe, it } from "vitest";

import { verificationOptions } from "../../verifications/index.ts";
import { CodeHarness } from "./codeHarness.ts";

/**
 * What a sign-in code does to an account nobody proved the address of, and
 * how one client's sends and guesses are kept from the owner's.
 */
describe("alepha/api/users - sign in by email code, per client", () => {
  it("takes an unverified account from whoever registered it first: its password and sessions go", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot();
    const victim = await h.user({ emailVerified: false });
    const squatter = h.browser();
    const before = await squatter.call(
      "POST",
      "/_auth/token?provider=credentials",
      { username: victim.email, password: "Secret-123" },
    );
    expect(before.status).toBe(200);
    const sessions = () =>
      h.realm
        .sessionRepository()
        .findMany({ where: { userId: { eq: victim.id } } });
    expect(await sessions()).toHaveLength(1);

    const owner = h.browser();
    await owner.call("POST", "/_auth/code", { email: victim.email });
    const verified = await owner.call("POST", "/_auth/code/verify", {
      code: h.codeFor(victim.email),
    });
    expect(verified.status).toBe(200);
    expect(verified.body.user.id).toBe(victim.id);

    const [user] = await h.usersWith(victim.email);
    expect(user!.emailVerified).toBe(true);
    expect(
      await h.realm
        .identityRepository()
        .findMany({ where: { userId: { eq: victim.id } } }),
    ).toHaveLength(0);
    // Only the session the code just opened is left.
    const left = await sessions();
    expect(left).toHaveLength(1);
    expect(left[0]!.refreshToken).not.toBe(before.body.refresh_token);

    const after = await h
      .browser()
      .call("POST", "/_auth/token?provider=credentials", {
        username: victim.email,
        password: "Secret-123",
      });
    expect(after.status).toBe(401);
  });

  it("revokes the API keys of an unverified account a code takes", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({ features: { apiKeys: true } });
    const victim = await h.user({ emailVerified: false });
    const keys = h.alepha.inject(ApiKeyService);
    const { apiKey } = await keys.create({
      userId: victim.id,
      name: "squatter's",
      roles: ["user"],
    });

    const owner = h.browser();
    await owner.call("POST", "/_auth/code", { email: victim.email });
    const verified = await owner.call("POST", "/_auth/code/verify", {
      code: h.codeFor(victim.email),
    });
    expect(verified.status).toBe(200);

    const [left] = await keys.list(victim.id);
    expect(left!.id).toBe(apiKey.id);
    expect(left!.revokedAt).toBeTruthy();
  });

  it("keeps the password of a verified account a code signs in", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot();
    const known = await h.user();
    const browser = h.browser();
    await browser.call("POST", "/_auth/code", { email: known.email });
    await browser.call("POST", "/_auth/code/verify", {
      code: h.codeFor(known.email),
    });

    const login = await h
      .browser()
      .call("POST", "/_auth/token?provider=credentials", {
        username: known.email,
        password: "Secret-123",
      });
    expect(login.status).toBe(200);
  });

  it("still sends the owner a code once a stranger spent the daily cap on their address", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot();
    const known = await h.user();
    const stranger = h.browser("203.0.113.7");
    const dateTime = h.alepha.inject(DateTimeProvider);
    // Kept within one day, as the cap counts since local midnight.
    const start = dateTime.pause();
    const minutesLeft = start.endOf("day").diff(start, "minutes");
    if (minutesLeft < 60) {
      await dateTime.travel([minutesLeft + 1, "minutes"]);
    }
    await stranger.call("POST", "/_auth/code", { email: known.email });
    for (let i = 0; i < 10; i++) {
      await dateTime.travel([91, "seconds"]);
      await stranger.call("POST", "/_auth/code/resend");
    }
    expect(h.mailsTo(known.email)).toHaveLength(10);

    const owner = h.browser("198.51.100.20");
    const sent = await owner.call("POST", "/_auth/code", {
      email: known.email,
    });
    expect(sent.status).toBe(200);
    expect(h.mailsTo(known.email)).toHaveLength(11);
    const verified = await owner.call("POST", "/_auth/code/verify", {
      code: h.codeFor(known.email),
    });
    expect(verified.status).toBe(200);
  });

  it("does not burn the owner's code with a stranger's wrong guesses", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot();
    const known = await h.user();
    const owner = h.browser("198.51.100.20");
    await owner.call("POST", "/_auth/code", { email: known.email });
    const code = h.codeFor(known.email);

    const stranger = h.browser("203.0.113.7");
    await stranger.call("POST", "/_auth/code", { email: known.email });
    for (let i = 0; i < 6; i++) {
      const guess = await stranger.call("POST", "/_auth/code/verify", {
        code: code === "000000" ? "111111" : "000000",
      });
      expect(guess.status).toBe(401);
    }
    // The owner's own code does not answer for the stranger either.
    const borrowed = await stranger.call("POST", "/_auth/code/verify", {
      code,
    });
    expect(borrowed.status).toBe(401);

    const verified = await owner.call("POST", "/_auth/code/verify", { code });
    expect(verified.status).toBe(200);
  });

  it("stops sending to an address past its ceiling, whichever clients asked", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot();
    const options = h.alepha.store.get(verificationOptions.key)!;
    h.alepha.store.set(verificationOptions.key, {
      ...options,
      code: { ...options.code, limitPerDay: 1 },
    });
    const known = await h.user();
    // limitPerDay x addressCeilingFactor (5): five clients get a code.
    for (let i = 0; i < 6; i++) {
      const sent = await h
        .browser(`203.0.113.${i + 1}`)
        .call("POST", "/_auth/code", { email: known.email });
      expect(sent.status).toBe(200);
    }
    expect(h.mailsTo(known.email)).toHaveLength(5);
  });

  it("counts the sends of one network as one client, its cookies dropped or not", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot();
    const options = h.alepha.store.get(verificationOptions.key)!;
    h.alepha.store.set(verificationOptions.key, {
      ...options,
      code: { ...options.code, limitPerDay: 1, verificationCooldown: 0 },
    });
    const known = await h.user();
    for (let i = 0; i < 3; i++) {
      // A fresh browser each time: no attempt cookie to carry.
      const sent = await h
        .browser("203.0.113.7")
        .call("POST", "/_auth/code", { email: known.email });
      expect(sent.status).toBe(200);
    }
    expect(h.mailsTo(known.email)).toHaveLength(1);

    // The owner, elsewhere, still gets theirs.
    await h
      .browser("198.51.100.20")
      .call("POST", "/_auth/code", { email: known.email });
    expect(h.mailsTo(known.email)).toHaveLength(2);
  });
});
