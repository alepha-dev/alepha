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
  PasskeyClient,
  ProfileRequiredError,
  ReactAuth,
} from "alepha/react/auth";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { HttpError } from "alepha/server";
import { AlephaServerLinks, LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { MemoryPasskeyClient } from "alepha/testing/webauthn";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { DialogProvider } from "../../core/useDialog.tsx";
import { AuthLogin } from "../AuthLogin.tsx";
import { AuthRegister } from "../AuthRegister.tsx";

/**
 * The code routes, answered from memory: a send is recorded, a code signs
 * in or asks for the profile the spec set, and the profile is recorded.
 */
class SignUpReactAuth extends ReactAuth {
  public static sent: string[] = [];
  public static profiles: unknown[] = [];
  public static profile?: ConstructorParameters<typeof ProfileRequiredError>[0];
  public static taken = false;

  public override async startSignIn(identifier: string): Promise<any> {
    SignUpReactAuth.sent.push(identifier);
    return {
      next: "code",
      others: [],
      sentTo: "n**@example.test",
      codeExpiration: 300,
      cooldown: 90,
    };
  }

  public override async sendSignInCode(email: string) {
    SignUpReactAuth.sent.push(email);
    return { sentTo: "a**@example.test", codeExpiration: 300, cooldown: 90 };
  }

  public override async loginCode(): Promise<any> {
    if (SignUpReactAuth.profile) {
      throw new ProfileRequiredError(SignUpReactAuth.profile);
    }
    return {};
  }

  public override async completeCodeSignUp(profile: unknown): Promise<any> {
    SignUpReactAuth.profiles.push(profile);
    if (SignUpReactAuth.taken) {
      SignUpReactAuth.taken = false;
      throw new HttpError(
        { status: 409 },
        { message: "This username is taken" },
      );
    }
    return {};
  }
}

/**
 * The account's passkeys: none yet, added with no proof asked.
 */
class Links extends LinkProvider {
  public static added: string[] = [];
  override client(): any {
    return new Proxy(
      {},
      {
        get: (_target, name: string) => {
          const action: any = async (input: any) => {
            if (name === "getMyPasskeys") {
              return { proof: "none", items: [] };
            }
            if (name === "createMyPasskeyOptions") {
              return {
                rp: { id: "localhost", name: "Test" },
                user: { id: "dXNlcg", name: "ada", displayName: "Ada" },
                challenge: "Y3JlYXRl",
                pubKeyCredParams: [{ type: "public-key", alg: -7 }],
              };
            }
            if (name === "createMyPasskey") {
              Links.added.push(input.body.name);
              return {};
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
 * `AuthRegister` on a realm that signs in by email code: "Create your
 * account", the email and the code; the profile step when the realm asks
 * for more; the passkey offer once the account exists; a closed realm.
 */
describe("AuthRegister - a realm with the email code", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
    document.elementFromPoint ??= () => null;
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
    SignUpReactAuth.sent = [];
    SignUpReactAuth.profiles = [];
    SignUpReactAuth.profile = undefined;
    SignUpReactAuth.taken = false;
    Links.added = [];
  });

  const realmConfig = (
    signIn: string[],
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
    }) as unknown as RealmConfig;

  const mount = async (
    node: React.ReactNode,
    options: { passkeys?: boolean } = {},
  ) => {
    alepha = Alepha.create()
      .with({ provide: PasskeyClient, use: MemoryPasskeyClient })
      .with({ provide: ReactAuth, use: SignUpReactAuth })
      .with({ provide: LinkProvider, use: Links })
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(AlephaReactAuth)
      .with(AlephaServerLinks);
    await alepha.start();
    alepha.inject(MemoryPasskeyClient).supported = options.passkeys ?? false;
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>{node}</DialogProvider>
      </AlephaContext.Provider>,
    );
  };

  const codeField = () =>
    document.querySelector<HTMLInputElement>("input[data-input-otp]");
  const sendAndType = async (email = "ada@example.test") => {
    fireEvent.change(screen.getByLabelText(/^Email/), {
      target: { value: email },
    });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(codeField()).toBeTruthy());
    fireEvent.change(codeField()!, { target: { value: "123456" } });
  };

  it("is the email and the code under Create your account, with no password", async () => {
    await mount(
      <AuthRegister realmConfig={realmConfig(["code", "password"])} />,
    );

    expect(screen.getByText("Create your account")).toBeTruthy();
    expect(screen.queryByLabelText(/^Password/)).toBeNull();
    expect(screen.getByText(/Already have an account\?/)).toBeTruthy();

    await sendAndType();
    expect(SignUpReactAuth.sent).toEqual(["ada@example.test"]);
    // A known or a new address alike: the code signs in, and there is no
    // passkey to offer on this realm.
    await waitFor(() => expect(codeField()).toBeNull());
    expect(screen.queryByText("Add a passkey")).toBeNull();
  });

  it("offers the realm's OAuth providers under the email, until the code is sent", async () => {
    const config = realmConfig(["code"]);
    config.authenticationMethods.push(
      { type: "OIDC", name: "google" } as never,
      { type: "OAUTH2", name: "github" } as never,
    );
    await mount(<AuthRegister realmConfig={config} />);

    expect(screen.getByText("OR")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Continue with Google/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Continue with Github/ }),
    ).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/^Email/), {
      target: { value: "ada@example.test" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(codeField()).toBeTruthy());
    expect(screen.queryByText("OR")).toBeNull();
    expect(screen.queryByRole("button", { name: /Continue with/ })).toBeNull();
  });

  it("shows no OR divider on a realm with no OAuth provider", async () => {
    await mount(<AuthRegister realmConfig={realmConfig(["code"])} />);
    expect(screen.queryByText("OR")).toBeNull();
    expect(screen.queryByRole("button", { name: /Continue with/ })).toBeNull();
  });

  it("asks a required username after the code, with no Skip, and says a taken one", async () => {
    SignUpReactAuth.profile = {
      email: "ada@example.test",
      fields: { username: "required" },
    };
    SignUpReactAuth.taken = true;
    await mount(
      <AuthRegister
        realmConfig={realmConfig(["code"], { username: "required" })}
      />,
    );
    await sendAndType();

    await screen.findByText("Complete your profile");
    expect(screen.getByTestId("auth-identifier").textContent).toBe(
      "ada@example.test",
    );
    expect(screen.queryByText("Skip")).toBeNull();

    fireEvent.change(screen.getByLabelText(/^Username/), {
      target: { value: "ada" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByText("This username is taken");

    fireEvent.change(screen.getByLabelText(/^Username/), {
      target: { value: "ada2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(SignUpReactAuth.profiles).toHaveLength(2));
    expect(SignUpReactAuth.profiles[1]).toEqual({ username: "ada2" });
  });

  it("offers optional names with Skip, which creates the account as it is", async () => {
    SignUpReactAuth.profile = {
      email: "ada@example.test",
      fields: { firstNameLastName: "optional" },
    };
    await mount(
      <AuthRegister
        realmConfig={realmConfig(["code"], { firstNameLastName: "optional" })}
      />,
    );
    await sendAndType();

    await screen.findByText("What should we call you?");
    expect(screen.getByLabelText(/^First name/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    await waitFor(() => expect(SignUpReactAuth.profiles).toEqual([{}]));
  });

  it("meets the same profile step on the sign-in page", async () => {
    SignUpReactAuth.profile = {
      email: "new@example.test",
      fields: { firstNameLastName: "optional" },
    };
    await mount(<AuthLogin realmConfig={realmConfig(["code"])} />);
    await sendAndType("new@example.test");

    await screen.findByText("What should we call you?");
    expect(screen.getByTestId("auth-identifier").textContent).toBe(
      "new@example.test",
    );
  });

  it("offers a passkey once the account exists, and Not now leaves", async () => {
    await mount(
      <AuthRegister realmConfig={realmConfig(["code", "passkey"])} />,
      { passkeys: true },
    );
    await sendAndType();

    await screen.findByRole("heading", { name: "Add a passkey" });
    expect(screen.getByText("Not now")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByText("Not now"));
    });
    expect(Links.added).toEqual([]);
  });

  it("adds the passkey from the offer", async () => {
    await mount(
      <AuthRegister realmConfig={realmConfig(["code", "passkey"])} />,
      { passkeys: true },
    );
    await sendAndType();

    await screen.findByRole("heading", { name: "Add a passkey" });
    fireEvent.click(screen.getByRole("button", { name: "Add a passkey" }));
    await waitFor(() => expect(Links.added).toHaveLength(1));
  });

  it("tells anyone that a closed realm is closed, and lets an invited address send its code", async () => {
    const closed = realmConfig(["code"], { registrationAllowed: false });
    await mount(<AuthRegister realmConfig={closed} />);
    expect(
      screen.getByText(
        "Registration is closed. Please contact your administrator.",
      ),
    ).toBeTruthy();
    expect(screen.queryByLabelText(/^Email/)).toBeNull();
    await alepha?.stop();
    document.body.innerHTML = "";

    await mount(
      <AuthRegister
        realmConfig={closed}
        preAuthorized
        lockedEmail="invited@example.test"
      />,
    );
    const email = screen.getByLabelText(/^Email/) as HTMLInputElement;
    expect(email.value).toBe("invited@example.test");
    expect(email.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Send me a code" }));
    await waitFor(() =>
      expect(SignUpReactAuth.sent).toEqual(["invited@example.test"]),
    );
  });

  it("keeps the password form for an invitation carrying a token, where the realm takes a password", async () => {
    await mount(
      <AuthRegister
        realmConfig={realmConfig(["code", "password"], {
          registrationAllowed: false,
        })}
        preAuthorized
        preAuthToken="invite-token"
        lockedEmail="invited@example.test"
      />,
    );
    expect(screen.getByLabelText(/^Password/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send me a code" })).toBeNull();
  });
});
