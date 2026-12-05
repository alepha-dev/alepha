import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import type { RealmConfig } from "alepha/api/users";
import { AlephaContext } from "alepha/react";
import {
  AlephaReactAuth,
  MfaRequiredError,
  PasskeyClient,
  ReactAuth,
} from "alepha/react/auth";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { HttpError } from "alepha/server";
import { AlephaServerLinks } from "alepha/server/links";
import { expectAccessible, setupJsdomMocks } from "alepha/testing/react";
import { MemoryPasskeyClient } from "alepha/testing/webauthn";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { DialogProvider } from "../../core/useDialog.tsx";
import { AuthLogin } from "../AuthLogin.tsx";

/**
 * `AuthLogin` against the realm's `signIn`: it opens on the first method's
 * form, lists the others as links under it, and runs the email-code steps.
 * The server side of the code is proven in node
 * (`api/users/__tests__/code-sign-in.spec.ts`); here `ReactAuth` answers
 * from memory, recording what the page asked.
 */
class CodeReactAuth extends ReactAuth {
  public static sent: string[] = [];
  public static codes: string[] = [];
  public static resent = 0;
  public static totp = false;

  public override async sendSignInCode(email: string) {
    CodeReactAuth.sent.push(email);
    return { sentTo: "a***@example.test", codeExpiration: 300, cooldown: 90 };
  }

  public override async resendSignInCode() {
    CodeReactAuth.resent += 1;
    return { sentTo: "a***@example.test", codeExpiration: 300, cooldown: 90 };
  }

  public override async loginCode(code: string): Promise<never> {
    CodeReactAuth.codes.push(code);
    if (CodeReactAuth.totp) {
      throw new MfaRequiredError({
        challenge: "c",
        methods: ["totp"],
        passkey: false,
      });
    }
    throw new HttpError({ status: 401 }, { message: "Invalid credentials" });
  }
}

describe("AuthLogin - the realm's sign-in methods", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
    // jsdom has no layout: the code field, focused on its step, asks
    // `input-otp` where it sits.
    document.elementFromPoint ??= () => null;
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
    CodeReactAuth.sent = [];
    CodeReactAuth.codes = [];
    CodeReactAuth.resent = 0;
    CodeReactAuth.totp = false;
  });

  const realmConfig = (
    signIn: string[] | undefined,
    extra: Record<string, unknown> = {},
  ) =>
    ({
      realmName: "default",
      authenticationMethods: [{ type: "CREDENTIALS", name: "credentials" }],
      settings: {
        username: "none",
        email: "required",
        phoneNumber: "none",
        registrationAllowed: true,
        resetPasswordAllowed: true,
        signIn,
      },
      ...extra,
    }) as unknown as RealmConfig;

  const mount = async (config: RealmConfig) => {
    alepha = Alepha.create()
      .with({ provide: PasskeyClient, use: MemoryPasskeyClient })
      .with({ provide: ReactAuth, use: CodeReactAuth })
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(AlephaReactAuth)
      .with(AlephaServerLinks);
    await alepha.start();
    alepha.inject(MemoryPasskeyClient).supported = true;
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <AuthLogin realmConfig={config} />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
  };

  const passwordField = () => screen.queryByLabelText(/^Password/);
  const codeField = () =>
    document.querySelector<HTMLInputElement>("input[data-input-otp]");

  it("code only: the email step, no password, no reset, no sign-up, no other method", async () => {
    await mount(realmConfig(["code"]));

    expect(screen.getByText("Send me a code")).toBeTruthy();
    expect(passwordField()).toBeNull();
    expect(screen.queryByText("Forgot password?")).toBeNull();
    expect(screen.queryByText(/Sign up/)).toBeNull();
    expect(screen.queryByText("Use a password")).toBeNull();
    expect(screen.queryByText("Use a passkey")).toBeNull();
    await expectAccessible();
  });

  it("code first: the email step, then links to the password and the passkey, and no sign-up", async () => {
    await mount(realmConfig(["code", "password", "passkey"]));

    expect(screen.getByText("Send me a code")).toBeTruthy();
    expect(passwordField()).toBeNull();
    expect(screen.getByText("Use a passkey")).toBeTruthy();
    expect(screen.queryByText(/Sign up/)).toBeNull();

    fireEvent.click(screen.getByText("Use a password"));
    expect(passwordField()).toBeTruthy();
    expect(screen.getByText("Forgot password?")).toBeTruthy();
    expect(screen.getByText("Use an email code")).toBeTruthy();
    // The email code is the sign-up, so the register page stays unlinked.
    expect(screen.queryByText(/Sign up/)).toBeNull();
  });

  it("password first: the password form and a link to the email code", async () => {
    await mount(realmConfig(["password", "code"]));

    expect(passwordField()).toBeTruthy();
    expect(screen.getByText("Use an email code")).toBeTruthy();
    expect(screen.queryByText("Send me a code")).toBeNull();
    expect(screen.queryByText(/Sign up/)).toBeNull();
  });

  it("password only, or no signIn at all: the password form, its reset and its sign-up", async () => {
    await mount(realmConfig(["password"]));

    expect(passwordField()).toBeTruthy();
    expect(screen.getByText("Forgot password?")).toBeTruthy();
    expect(screen.getByText(/Sign up/)).toBeTruthy();
    expect(screen.queryByText("Use an email code")).toBeNull();
    await alepha?.stop();
    document.body.innerHTML = "";

    await mount(realmConfig(undefined));
    expect(passwordField()).toBeTruthy();
    expect(screen.getByText(/Sign up/)).toBeTruthy();
  });

  it("passkey first: the passkey button, then a link to the password", async () => {
    await mount(realmConfig(["passkey", "password"]));

    expect(screen.getByText("Sign in with a passkey")).toBeTruthy();
    expect(passwordField()).toBeNull();
    expect(screen.getByText("Use a password")).toBeTruthy();
  });

  it("sends a code, counts the resend down, and says a refused code generically", async () => {
    await mount(realmConfig(["code"]));

    fireEvent.change(screen.getByLabelText(/^Email/), {
      target: { value: "ada@example.test" },
    });
    fireEvent.click(screen.getByText("Send me a code"));

    await screen.findByText("We sent a code to a***@example.test.");
    expect(CodeReactAuth.sent).toEqual(["ada@example.test"]);
    const resend = screen.getByText("Resend (in 90 s)").closest("button")!;
    expect(resend.disabled).toBe(true);

    fireEvent.change(codeField()!, { target: { value: "123456" } });
    await screen.findByText("That code did not work.");
    expect(CodeReactAuth.codes).toEqual(["123456"]);
    expect(screen.queryByText(/account/i)).toBeNull();

    fireEvent.click(screen.getByText("Use another email"));
    expect(screen.getByLabelText(/^Email/)).toBeTruthy();
  });

  it("goes to the second-factor step when the account owes a TOTP after the code", async () => {
    CodeReactAuth.totp = true;
    await mount(realmConfig(["code", "password"]));

    fireEvent.change(screen.getByLabelText(/^Email/), {
      target: { value: "ada@example.test" },
    });
    fireEvent.click(screen.getByText("Send me a code"));
    await waitFor(() => expect(codeField()).toBeTruthy());
    fireEvent.change(codeField()!, { target: { value: "123456" } });

    await screen.findByText("Two-step verification");
    expect(
      screen.getByText("Enter the code from your authenticator app."),
    ).toBeTruthy();
  });

  it("waits for the captcha before sending, when the realm asks for one", async () => {
    await mount(realmConfig(["code"], { captchaSiteKey: "site-key" }));

    const send = screen.getByText("Send me a code").closest("button")!;
    await waitFor(() => expect(send.disabled).toBe(true));
  });
});
