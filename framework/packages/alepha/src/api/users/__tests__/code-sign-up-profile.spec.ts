import { DateTimeProvider } from "alepha/datetime";
import { describe, it } from "vitest";

import { MfaService } from "../services/MfaService.ts";
import { TotpService } from "../services/TotpService.ts";
import { CodeHarness } from "./codeHarness.ts";

/**
 * A sign-up by email code on a realm that asks for more than the email: the
 * code proves the address and answers `PROFILE_REQUIRED`, and
 * `/_auth/code/complete` takes the fields and creates the account.
 */
describe("alepha/api/users - code sign-up with a profile step", () => {
  const prove = async (h: CodeHarness, email: string) => {
    const browser = h.browser();
    await browser.call("POST", "/_auth/code", { email });
    const verified = await browser.call("POST", "/_auth/code/verify", {
      code: h.codeFor(email),
    });
    return { browser, verified };
  };

  it("asks a required username after the code, then creates the verified account with it", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({ settings: { username: "required" } });
    const { browser, verified } = await prove(h, "ada@example.test");

    expect(verified.status).toBe(401);
    expect(verified.body.name).toBe("PROFILE_REQUIRED");
    expect(verified.body.data).toMatchObject({
      email: "ada@example.test",
      fields: { username: "required" },
    });
    expect(await h.usersWith("ada@example.test")).toHaveLength(0);

    const missing = await browser.call("POST", "/_auth/code/complete", {});
    expect(missing.status).toBe(400);

    const done = await browser.call("POST", "/_auth/code/complete", {
      username: "ada",
    });
    expect(done.status).toBe(200);
    expect(done.body.access_token).toBeTruthy();
    expect(done.body.provider).toBe("code");
    const [user] = await h.usersWith("ada@example.test");
    expect(user?.username).toBe("ada");
    expect(user?.emailVerified).toBe(true);

    // The proof is spent.
    const again = await browser.call("POST", "/_auth/code/complete", {
      username: "ada2",
    });
    expect(again.status).toBe(401);
  });

  it("offers optional names, and a skip creates the account at once", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({
      settings: { firstNameLastName: "optional" },
    });
    const { browser, verified } = await prove(h, "lin@example.test");
    expect(verified.body.data.fields).toEqual({
      firstNameLastName: "optional",
    });

    const skipped = await browser.call("POST", "/_auth/code/complete", {});
    expect(skipped.status).toBe(200);
    const [user] = await h.usersWith("lin@example.test");
    expect(user?.firstName ?? undefined).toBeUndefined();

    const named = await prove(h, "grace@example.test");
    await named.browser.call("POST", "/_auth/code/complete", {
      firstName: "Grace",
      lastName: "Hopper",
    });
    const [grace] = await h.usersWith("grace@example.test");
    expect([grace?.firstName, grace?.lastName]).toEqual(["Grace", "Hopper"]);
  });

  it("refuses a taken username and keeps the proof for another try", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({ settings: { username: "required" } });
    const first = await prove(h, "one@example.test");
    await first.browser.call("POST", "/_auth/code/complete", {
      username: "taken",
    });

    const { browser } = await prove(h, "two@example.test");
    const clash = await browser.call("POST", "/_auth/code/complete", {
      username: "Taken",
    });
    expect(clash.status).toBe(409);
    const blocked = await browser.call("POST", "/_auth/code/complete", {
      username: "x",
    });
    expect(blocked.status).toBe(400);

    const other = await browser.call("POST", "/_auth/code/complete", {
      username: "second",
    });
    expect(other.status).toBe(200);
  });

  it("asks the TOTP of an account that appeared for the address since the proof", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({
      settings: {
        username: "required",
        mfa: { totp: "optional", emailCode: "disabled" },
      },
    });
    const { browser, verified } = await prove(h, "eve@example.test");
    expect(verified.body.name).toBe("PROFILE_REQUIRED");

    const known = await h.user({ email: "eve@example.test" });
    const mfa = h.alepha.inject(MfaService);
    const totp = h.alepha.inject(TotpService);
    const enrollment = await mfa.beginTotpEnrollment(known.id);
    await mfa.activateTotp(
      known.id,
      totp.codeForCounter(enrollment.secret, totp.currentStep()),
    );

    const step = await browser.call("POST", "/_auth/code/complete", {
      username: "eve",
    });
    expect(step.status).toBe(401);
    expect(step.body.name).toBe("MFA_REQUIRED");
    expect(step.body.data.methods).toEqual(["totp"]);
    expect(step.body.access_token).toBeUndefined();
  });

  it("refuses a proof older than ten minutes, or none at all", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({ settings: { username: "required" } });
    const { browser } = await prove(h, "late@example.test");
    await h.alepha.inject(DateTimeProvider).travel([11, "minutes"]);
    const late = await browser.call("POST", "/_auth/code/complete", {
      username: "late",
    });
    expect(late.status).toBe(401);
    expect(await h.usersWith("late@example.test")).toHaveLength(0);

    const none = await h
      .browser()
      .call("POST", "/_auth/code/complete", { username: "nobody" });
    expect(none.status).toBe(401);
  });

  it("signs a known address in after the code, with no profile step", async ({
    expect,
  }) => {
    const h = await CodeHarness.boot({ settings: { username: "required" } });
    const known = await h.user();
    const { verified } = await prove(h, known.email);
    expect(verified.status).toBe(200);
    expect(verified.body.user.id).toBe(known.id);
  });
});
