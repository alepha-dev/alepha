import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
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
import { SignInEmailError, type SignInStartResponse } from "alepha/server/auth";
import { AlephaServerLinks } from "alepha/server/links";
import { expectAccessible, setupJsdomMocks } from "alepha/testing/react";
import { MemoryPasskeyClient } from "alepha/testing/webauthn";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { DialogProvider } from "../../core/useDialog.tsx";
import { AuthLogin } from "../AuthLogin.tsx";

/**
 * `AuthLogin`, email first: the identifier, then the method `/_auth/start`
 * chose for the account, the others behind one link; and the one-screen
 * form of a realm without the email code. The server side is proven in
 * node (`api/users/__tests__/sign-in-start.spec.ts`); here `ReactAuth`
 * answers from memory, recording what the page asked.
 */
class CodeReactAuth extends ReactAuth {
  public static started: string[] = [];
  /** The captcha token each start and each send carried. */
  public static tokens: Array<string | undefined> = [];
  public static answer: SignInStartResponse = {
    next: "password",
    others: [],
  };
  /** Thrown by the start instead of answering. */
  public static refusal: Error | undefined;
  public static sent: string[] = [];
  public static codes: string[] = [];
  public static passwords: string[] = [];
  public static totp = false;

  public override async startSignIn(
    identifier: string,
    options: { captchaToken?: string } = {},
  ) {
    CodeReactAuth.started.push(identifier);
    CodeReactAuth.tokens.push(options.captchaToken);
    if (CodeReactAuth.refusal) throw CodeReactAuth.refusal;
    return CodeReactAuth.answer;
  }

  public override async sendSignInCode(
    email: string,
    options: { captchaToken?: string } = {},
  ) {
    CodeReactAuth.sent.push(email);
    CodeReactAuth.tokens.push(options.captchaToken);
    return { sentTo: "a***@example.test", codeExpiration: 300, cooldown: 90 };
  }

  public override async resendSignInCode() {
    return { sentTo: "a***@example.test", codeExpiration: 300, cooldown: 90 };
  }

  public override async login(
    _provider: string,
    options: { password?: string },
  ): Promise<never> {
    CodeReactAuth.passwords.push(options.password ?? "");
    throw new HttpError({ status: 401 }, { message: "Invalid credentials" });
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

describe("AuthLogin - email first", () => {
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
    CodeReactAuth.started = [];
    CodeReactAuth.tokens = [];
    CodeReactAuth.answer = { next: "password", others: [] };
    CodeReactAuth.refusal = undefined;
    CodeReactAuth.sent = [];
    CodeReactAuth.codes = [];
    CodeReactAuth.passwords = [];
    CodeReactAuth.totp = false;
  });

  const realmConfig = (
    signIn: string[] | undefined,
    extra: Record<string, unknown> = {},
    settings: Record<string, unknown> = {},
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
        ...settings,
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
  const identify = async (value = "ada@example.test") => {
    fireEvent.change(screen.getByLabelText(/^Email/), { target: { value } });
    fireEvent.click(screen.getByText("Continue"));
  };

  it("step 1: the email, Continue, the passkey button and the sign-up link", async () => {
    await mount(realmConfig(["code", "password", "passkey"]));

    expect(screen.getByLabelText(/^Email/)).toBeTruthy();
    expect(screen.getByText("Continue")).toBeTruthy();
    expect(screen.getByText("Sign in with a passkey")).toBeTruthy();
    expect(passwordField()).toBeNull();
    expect(screen.queryByText("Forgot password?")).toBeNull();
    expect(
      screen.getByRole("link", { name: /Sign up/ }).getAttribute("href"),
    ).toBe("/auth/register?realm=default");
    expect(screen.queryByText("Use a password")).toBeNull();
    expect(screen.queryByText("Use an email code")).toBeNull();
    expect(screen.getByLabelText(/^Email/).getAttribute("autocomplete")).toBe(
      "email webauthn",
    );
    await expectAccessible();
  });

  it("the same step, whatever order signIn lists the methods in", async () => {
    await mount(realmConfig(["passkey", "password", "code"]));
    expect(screen.getByText("Continue")).toBeTruthy();
    expect(passwordField()).toBeNull();
  });

  it("step 2, password: the email as a chip, the password, reset, and the other methods behind one link", async () => {
    CodeReactAuth.answer = { next: "password", others: ["code", "passkey"] };
    await mount(realmConfig(["code", "password", "passkey"]));

    await identify();
    await waitFor(() => expect(passwordField()).toBeTruthy());
    expect(CodeReactAuth.started).toEqual(["ada@example.test"]);
    expect(screen.getByTestId("auth-identifier").textContent).toBe(
      "ada@example.test",
    );
    expect(screen.getByText("Forgot password?")).toBeTruthy();
    expect(screen.queryByText("Continue")).toBeNull();

    fireEvent.click(screen.getByText("Use another method"));
    expect(screen.getByText("Email me a code")).toBeTruthy();
    expect(screen.getByText("Use a passkey")).toBeTruthy();

    fireEvent.change(passwordField()!, { target: { value: "wrong" } });
    fireEvent.click(screen.getByText("Sign in"));
    await screen.findByText("Invalid identifier or password");
    expect(CodeReactAuth.passwords).toEqual(["wrong"]);
    await expectAccessible();

    fireEvent.click(screen.getByText("Change"));
    expect(screen.getByText("Continue")).toBeTruthy();
  });

  it("code and password only: the password step offers the code instead, which sends it and opens the boxes", async () => {
    CodeReactAuth.answer = { next: "password", others: ["code"] };
    await mount(realmConfig(["code", "password"]));

    await identify();
    fireEvent.click(await screen.findByText("Email me a code instead"));
    await waitFor(() => expect(codeField()).toBeTruthy());
    expect(CodeReactAuth.sent).toEqual(["ada@example.test"]);
    expect(
      screen.getByText("We sent a code to a***@example.test."),
    ).toBeTruthy();
    // And back to the password from the code.
    fireEvent.click(screen.getByText("Use another method"));
    fireEvent.click(screen.getByText("Use my password"));
    expect(passwordField()).toBeTruthy();
  });

  it("step 2, code: the boxes open on the code the start sent, with no second send", async () => {
    CodeReactAuth.answer = {
      next: "code",
      others: ["passkey"],
      sentTo: "o***@example.test",
      codeExpiration: 300,
      cooldown: 90,
    };
    await mount(realmConfig(["code", "passkey"]));

    await identify("owner");
    await screen.findByText("We sent a code to o***@example.test.");
    expect(CodeReactAuth.sent).toEqual([]);
    expect(
      screen.getByText("Resend (in 90 s)").closest("button")!.disabled,
    ).toBe(true);

    fireEvent.change(codeField()!, { target: { value: "123456" } });
    await screen.findByText(
      "That code did not work. Check it, or use Resend to get a new one.",
    );
    expect(CodeReactAuth.codes).toEqual(["123456"]);
    expect(screen.queryByText(/account/i)).toBeNull();

    fireEvent.click(screen.getByText("Use another email"));
    expect(screen.getByText("Continue")).toBeTruthy();
  });

  it("names the field after the realm's identifiers, and says an unknown username on step 1", async () => {
    CodeReactAuth.answer = { next: "unknown", others: [] };
    await mount(realmConfig(["code"], {}, { username: "optional" }));

    expect(screen.getByLabelText(/^Email or username/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^Email or username/), {
      target: { value: "nobody" },
    });
    fireEvent.click(screen.getByText("Continue"));
    await screen.findByText("No account with this username");
    expect(screen.getByText("Continue")).toBeTruthy();
  });

  it.each([
    ["malformed", "Enter a valid email address"],
    [
      "unreachable",
      "We cannot send an email to this address. Check it, or sign in another way.",
    ],
  ] as const)(
    "says under the field that an address is %s, and stays on step 1",
    async (reason, message) => {
      CodeReactAuth.refusal = new SignInEmailError({ reason });
      await mount(realmConfig(["code", "password"]));

      await identify();
      await screen.findByText(message);
      expect(screen.getByText("Continue")).toBeTruthy();
      expect(codeField()).toBeFalsy();
    },
  );

  it("goes to the second-factor step when the account owes a TOTP after the code", async () => {
    CodeReactAuth.totp = true;
    CodeReactAuth.answer = {
      next: "code",
      others: [],
      sentTo: "a***@example.test",
      codeExpiration: 300,
      cooldown: 90,
    };
    await mount(realmConfig(["code", "password"]));

    await identify();
    await waitFor(() => expect(codeField()).toBeTruthy());
    fireEvent.change(codeField()!, { target: { value: "123456" } });

    await screen.findByText("Two-step verification");
  });

  describe("the captcha, when the realm asks for one", () => {
    // A Turnstile the spec drives: each render is kept, its callbacks
    // called by hand.
    let widgets: any[] = [];
    beforeEach(() => {
      widgets = [];
      (window as any).turnstile = {
        render: (_el: HTMLElement, options: any) => {
          widgets.push(options);
          return `widget-${widgets.length}`;
        },
        reset: () => {},
        remove: () => {},
      };
    });
    afterEach(() => {
      delete (window as any).turnstile;
    });
    const captcha = () => screen.getByTestId("captcha");

    it("stays out of sight and takes no room unless Turnstile asks something", async () => {
      await mount(realmConfig(["code"], { captchaSiteKey: "site-key" }));
      await waitFor(() => expect(widgets).toHaveLength(1));
      expect(widgets[0].appearance).toBe("interaction-only");
      expect(captcha().dataset.shown).toBe("false");
      expect(captcha().style.position).toBe("absolute");
      expect(captcha().style.height).toBe("0px");

      await act(async () => widgets[0]["before-interactive-callback"]());
      expect(captcha().dataset.shown).toBe("true");
      expect(captcha().style.position).toBe("");
      await act(async () => widgets[0]["after-interactive-callback"]());
      expect(captcha().dataset.shown).toBe("false");
    });

    it("Continue waits for the token, and the switch to a code sends a fresh one", async () => {
      CodeReactAuth.answer = { next: "password", others: ["code"] };
      await mount(
        realmConfig(["code", "password"], { captchaSiteKey: "site-key" }),
      );
      await waitFor(() => expect(widgets).toHaveLength(1));

      const send = screen.getByText("Continue").closest("button")!;
      expect(send.disabled).toBe(false);
      await identify();
      // Turnstile is still at work: nothing is posted yet.
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(CodeReactAuth.started).toEqual([]);

      await act(async () => widgets[0].callback("token-1"));
      await waitFor(() => expect(passwordField()).toBeTruthy());
      expect(CodeReactAuth.tokens).toEqual(["token-1"]);

      // A token is single-use: the password step has a widget of its own,
      // above the switch, which waits for its token.
      await waitFor(() => expect(widgets).toHaveLength(2));
      fireEvent.click(await screen.findByText("Email me a code instead"));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(CodeReactAuth.sent).toEqual([]);
      await act(async () => widgets[1].callback("token-2"));
      await waitFor(() => expect(codeField()).toBeTruthy());
      expect(CodeReactAuth.tokens).toEqual(["token-1", "token-2"]);
    });
  });

  it("links sign-up on a realm with the code alone, never on a closed one", async () => {
    await mount(realmConfig(["code"]));
    expect(screen.getByRole("link", { name: /Sign up/ })).toBeTruthy();
    await alepha?.stop();
    document.body.innerHTML = "";

    await mount(realmConfig(["code"], {}, { registrationAllowed: false }));
    expect(screen.getByLabelText(/^Email/)).toBeTruthy();
    expect(screen.queryByText(/Sign up/)).toBeNull();
  });

  describe("a realm without the email code: the one-screen form", () => {
    it("password and passkey: identifier, password and the passkey button together", async () => {
      await mount(realmConfig(["password", "passkey"]));

      expect(passwordField()).toBeTruthy();
      expect(screen.getByText("Sign in with a passkey")).toBeTruthy();
      expect(screen.getByText("Forgot password?")).toBeTruthy();
      expect(screen.queryByText("Continue")).toBeNull();
      await expectAccessible();
    });

    it("whatever order signIn lists them in", async () => {
      await mount(realmConfig(["passkey", "password"]));
      expect(passwordField()).toBeTruthy();
      expect(screen.getByText("Sign in with a passkey")).toBeTruthy();
    });

    it("password only, or no signIn at all: the form, its reset and its sign-up", async () => {
      await mount(realmConfig(["password"]));

      expect(passwordField()).toBeTruthy();
      expect(screen.getByText("Forgot password?")).toBeTruthy();
      expect(screen.getByText(/Sign up/)).toBeTruthy();
      expect(screen.queryByText("Sign in with a passkey")).toBeNull();
      await alepha?.stop();
      document.body.innerHTML = "";

      await mount(realmConfig(undefined));
      expect(passwordField()).toBeTruthy();
      expect(screen.getByText(/Sign up/)).toBeTruthy();
    });
  });
});
