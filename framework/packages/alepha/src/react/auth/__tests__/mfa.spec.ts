import "../../../server/core/__tests__/browser-fetch.ts";
import { randomUUID } from "node:crypto";

import { Alepha } from "alepha";
import { $issuer, AlephaSecurity, currentUserAtom } from "alepha/security";
import { AlephaServer, HttpError, ServerProvider } from "alepha/server";
import { $auth, type WithSecondFactorFn } from "alepha/server/auth";
import { $client } from "alepha/server/links";
import { describe, it } from "vitest";

import {
  MfaRequiredError,
  ReactAuth,
  type ReactAuthProvider,
} from "../index.ts";

const user = {
  id: randomUUID(),
  name: "Ada Lovelace",
  username: "ada",
  roles: ["user"],
};

const VALID_CODE = "123456";

class App {
  issuer = $issuer({
    secret: "my-secret-key",
    roles: [{ name: "user", default: true, permissions: [{ name: "*" }] }],
  });

  auth = $auth({
    issuer: this.issuer,
    credentials: {
      account: () => user,
    },
  });

  api = $client<ReactAuthProvider>();
}

const setup = async () => {
  const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } })
    .with(AlephaServer)
    .with(AlephaSecurity)
    .with(App);

  await alepha.start();

  const issuer = alepha.inject(App).issuer as typeof App.prototype.issuer &
    WithSecondFactorFn;
  issuer.secondFactor = () => ["emailCode"];
  issuer.startSecondFactor = () => ({ sentTo: "a**@example.com" });
  issuer.verifySecondFactor = (_user, _method, code) => code === VALID_CODE;

  return {
    alepha,
    auth: alepha.inject(ReactAuth),
    hostname: alepha.inject(ServerProvider).hostname,
  };
};

describe("alepha/react/auth - second factor", () => {
  it("should surface the challenge instead of signing the user in", async ({
    expect,
  }) => {
    const ctx = await setup();

    const error = await ctx.auth
      .login("auth", {
        username: "ada",
        password: "***",
        hostname: ctx.hostname,
      })
      .catch((it) => it);

    // Rebuilt by HttpClient from the response body: the class, not a
    // plain HttpError carrying its name.
    expect(error).toBeInstanceOf(MfaRequiredError);
    expect(error.data.methods).toEqual(["emailCode"]);
    expect(error.data.sentTo).toBe("a**@example.com");
    // Nothing may be signed in yet.
    expect(ctx.alepha.store.get(currentUserAtom)).toBeUndefined();
  });

  it("should sign the user in once the code clears", async ({ expect }) => {
    const ctx = await setup();
    const error = await ctx.auth
      .login("auth", {
        username: "ada",
        password: "***",
        hostname: ctx.hostname,
      })
      .catch((it) => it);

    const tokens = await ctx.auth.loginMfa(error.data.challenge, VALID_CODE, {
      hostname: ctx.hostname,
    });

    expect(tokens.access_token).toBeTruthy();
    expect(ctx.alepha.store.get(currentUserAtom)?.id).toBe(user.id);
  });

  it("should keep the user signed out on a wrong code", async ({ expect }) => {
    const ctx = await setup();
    const error = await ctx.auth
      .login("auth", {
        username: "ada",
        password: "***",
        hostname: ctx.hostname,
      })
      .catch((it) => it);

    await expect(
      ctx.auth.loginMfa(error.data.challenge, "000000", {
        hostname: ctx.hostname,
      }),
    ).rejects.toThrow();

    expect(ctx.alepha.store.get(currentUserAtom)).toBeUndefined();
  });

  it("should not treat an ordinary failure as a second-factor challenge", async ({
    expect,
  }) => {
    expect(new Error("boom")).not.toBeInstanceOf(MfaRequiredError);
    expect(
      HttpError.fromJSON({
        name: "MFA_REQUIRED",
        message: "no challenge data",
        data: { status: 401 },
      }),
    ).not.toBeInstanceOf(MfaRequiredError);
  });
});
