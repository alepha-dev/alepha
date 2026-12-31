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
import { AlephaReactAuth, ReactAuth } from "alepha/react/auth";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import type { SignInStartResponse } from "alepha/server/auth";
import { AlephaServerLinks, LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { DialogProvider } from "../../core/useDialog.tsx";
import { AuthLogin } from "../AuthLogin.tsx";
import { AuthLoginCode } from "../AuthLoginCode.tsx";
import { AuthRegister } from "../AuthRegister.tsx";
import { AuthResetPassword } from "../AuthResetPassword.tsx";

/** The captcha token of every request the forms sent, in order. */
let tokens: Array<string | undefined> = [];
let answer: SignInStartResponse;

class CaptchaReactAuth extends ReactAuth {
  public override async startSignIn(
    _identifier: string,
    options: { captchaToken?: string } = {},
  ) {
    tokens.push(options.captchaToken);
    return answer;
  }

  public override async sendSignInCode(
    _email: string,
    options: { captchaToken?: string } = {},
  ) {
    tokens.push(options.captchaToken);
    return { sentTo: "a***@example.test", codeExpiration: 300, cooldown: 90 };
  }
}

class Links extends LinkProvider {
  override client(): any {
    return new Proxy(
      {},
      {
        get: (_target, name: string) => {
          const action: any = async (input: any) => {
            if (
              name === "createPasswordResetIntent" ||
              name === "createRegistrationIntent"
            ) {
              tokens.push(input.body.captchaToken);
              return {
                intentId: "intent-1",
                expiresAt: "2099-01-01",
                expectEmailVerification: true,
              };
            }
            return undefined;
          };
          action.can = () => true;
          return action;
        },
      },
    );
  }
}

/**
 * Cloudflare asks the visitor to tick its box: every form that waits for the
 * token shows the box directly above its button, which is then disabled
 * rather than spinning, and sends by itself once the box is ticked.
 */
describe("Auth forms - Turnstile asks for a click", () => {
  let alepha: Alepha | undefined;
  let widgets: any[] = [];

  beforeAll(() => {
    setupJsdomMocks();
    document.elementFromPoint ??= () => null;
  });

  beforeEach(() => {
    tokens = [];
    widgets = [];
    answer = { next: "password", others: ["code"] };
    (window as any).turnstile = {
      render: (_el: HTMLElement, options: any) => {
        widgets.push(options);
        return `widget-${widgets.length}`;
      },
      reset: () => {},
      remove: () => {},
    };
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
    delete (window as any).turnstile;
  });

  const realmConfig = (signIn?: string[]) =>
    ({
      realmName: "default",
      captchaSiteKey: "site-key",
      authenticationMethods: [{ type: "CREDENTIALS", name: "credentials" }],
      settings: {
        username: "none",
        email: "required",
        phoneNumber: "none",
        registrationAllowed: true,
        resetPasswordAllowed: true,
        signIn,
      },
    }) as unknown as RealmConfig;

  const mount = async (node: ReactNode) => {
    alepha = Alepha.create()
      .with({ provide: ReactAuth, use: CaptchaReactAuth })
      .with({ provide: LinkProvider, use: Links })
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(AlephaReactAuth)
      .with(AlephaServerLinks);
    await alepha.start();
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>{node}</DialogProvider>
      </AlephaContext.Provider>,
    );
  };

  const type = (label: RegExp, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const button = (name: string) =>
    screen.getByRole<HTMLButtonElement>("button", { name });

  /**
   * Press the button, then play Turnstile: at work, asking for a click,
   * ticked. Ends with the request sent, carrying `token`.
   */
  const challenge = async (name: string, token: string) => {
    const sent = tokens.length;
    await waitFor(() => expect(widgets.length).toBeGreaterThan(0));
    const widget = widgets.at(-1);
    expect(button(name).disabled).toBe(false);
    fireEvent.click(button(name));

    // At work by itself: the button shows it.
    await waitFor(() =>
      expect(button(name).getAttribute("aria-busy")).toBe("true"),
    );

    // It asks for a click: the box is what the person acts on now.
    await act(async () => widget["before-interactive-callback"]());
    expect(screen.getByTestId("captcha").dataset.shown).toBe("true");
    expect(screen.getByTestId("captcha").nextElementSibling).toBe(button(name));
    expect(button(name).getAttribute("aria-busy")).toBeNull();
    expect(button(name).disabled).toBe(true);
    expect(tokens).toHaveLength(sent);

    // Ticked: the form goes on by itself.
    await act(async () => {
      widget["after-interactive-callback"]();
      widget.callback(token);
    });
    await waitFor(() => expect(tokens).toHaveLength(sent + 1));
    expect(tokens.at(-1)).toBe(token);
  };

  it("sign-in: Continue, then the switch to a code", async () => {
    await mount(<AuthLogin realmConfig={realmConfig(["code", "password"])} />);
    type(/^Email/, "ada@example.test");
    await challenge("Continue", "token-1");

    await screen.findByText("Email me a code instead");
    await waitFor(() => expect(widgets).toHaveLength(2));
    await challenge("Email me a code instead", "token-2");
  });

  it("sign-in: a box left unticked is forgotten with its step", async () => {
    await mount(<AuthLogin realmConfig={realmConfig(["code", "password"])} />);
    await waitFor(() => expect(widgets).toHaveLength(1));
    type(/^Email/, "ada@example.test");
    // The token is there, then Turnstile asks again before the answer lands.
    await act(async () => widgets[0].callback("token-1"));
    await act(async () => widgets[0]["before-interactive-callback"]());
    fireEvent.click(button("Continue"));

    await screen.findByText("Email me a code instead");
    fireEvent.click(button("Email me a code instead"));
    await waitFor(() =>
      expect(button("Email me a code instead").getAttribute("aria-busy")).toBe(
        "true",
      ),
    );
  });

  it("sign-in: going back while the box waits drops the switch to a code", async () => {
    await mount(<AuthLogin realmConfig={realmConfig(["code", "password"])} />);
    type(/^Email/, "ada@example.test");
    await challenge("Continue", "token-1");
    await screen.findByText("Email me a code instead");
    await waitFor(() => expect(widgets).toHaveLength(2));
    fireEvent.click(button("Email me a code instead"));
    await act(async () => widgets[1]["before-interactive-callback"]());

    fireEvent.click(
      screen
        .getByTestId("auth-identifier")
        .closest("form")!
        .querySelector("button[type=button]")!,
    );
    await screen.findByText("Continue");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(tokens).toEqual(["token-1"]);
    expect(button("Continue").disabled).toBe(false);
  });

  it("email code", async () => {
    await mount(
      <AuthLoginCode
        captchaSiteKey="site-key"
        onSignedIn={() => {}}
        onChallenge={() => {}}
      />,
    );
    type(/^Email/, "ada@example.test");
    await challenge("Send me a code", "token-1");
  });

  it("sign-up", async () => {
    await mount(<AuthRegister realmConfig={realmConfig()} />);
    type(/^Email/, "ada@example.test");
    type(/^Password/, "Abcdef123!");
    await challenge("Create account", "token-1");
  });

  it("password reset: the send, then the resend", async () => {
    await mount(<AuthResetPassword realmConfig={realmConfig()} />);
    type(/^Email/, "ada@example.test");
    await challenge("Send verification code", "token-1");

    await screen.findByText("Enter the 6-digit code");
    await waitFor(() => expect(widgets).toHaveLength(2));
    await challenge("Resend code", "token-2");
  });
});
