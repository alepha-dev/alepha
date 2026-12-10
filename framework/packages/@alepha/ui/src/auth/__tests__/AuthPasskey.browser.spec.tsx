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
import { setupJsdomMocks, expectAccessible } from "alepha/testing/react";
import { MemoryPasskeyClient } from "alepha/testing/webauthn";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { DialogProvider } from "../../core/useDialog.tsx";
import { AuthLogin } from "../AuthLogin.tsx";
import { AuthMfaStep } from "../AuthMfaStep.tsx";

/**
 * The sign-in side of passkeys, with `PasskeyClient` substituted by its
 * memory twin: the button and the autofill appear when the realm and the
 * browser allow them, the identifier keeps its hint with `webauthn`
 * appended, the autofill ceremony is aborted on unmount, and the second
 * factor step offers a passkey beside the code field. The full sign-in
 * against a realm is proven in node (`api/users/__tests__/passkey-react-auth.spec.ts`).
 */
/**
 * `loginPasskey` with no server behind it: straight to the ceremony, so the
 * spec sees exactly which ceremonies the page starts and aborts.
 */
class OfflineReactAuth extends ReactAuth {
  public override async loginPasskey(
    options: Parameters<ReactAuth["loginPasskey"]>[0] = {},
  ) {
    const result = await this.passkeys.get(
      { challenge: "Y2hhbGxlbmdl", allowCredentials: [] },
      { mediation: options.mediation, signal: options.signal },
    );
    return result.ok ? ({} as never) : undefined;
  }
}

/**
 * A passkey the realm accepts as a first factor only: once a ceremony
 * settles, the server asks for the second factor, as
 * `/_auth/passkey/verify` does for an authenticator that did not verify the
 * user on an account with TOTP.
 */
class SecondFactorReactAuth extends ReactAuth {
  public override async loginPasskey(
    options: Parameters<ReactAuth["loginPasskey"]>[0] = {},
  ): Promise<never> {
    await this.passkeys.get(
      { challenge: "Y2hhbGxlbmdl", allowCredentials: [] },
      { mediation: options.mediation, signal: options.signal },
    );
    throw new MfaRequiredError({
      challenge: "c",
      methods: ["totp"],
      passkey: false,
    });
  }
}

/**
 * A browser that refuses the silent ceremony as the page mounts, before
 * anyone asked for a passkey: what the Chromium Playwright drives answers.
 */
class RefusingAutofillReactAuth extends ReactAuth {
  public override async loginPasskey(
    options: Parameters<ReactAuth["loginPasskey"]>[0] = {},
  ): Promise<never> {
    if (options.mediation === "conditional") {
      throw new DOMException(
        "Resident credentials or empty 'allowCredentials' lists are not supported at this time.",
        "NotSupportedError",
      );
    }
    throw new HttpError({ status: 401 }, { message: "Invalid passkey" });
  }
}

/**
 * A passkey picked from the autofill that the server refuses.
 */
class RefusedPasskeyReactAuth extends ReactAuth {
  public override async loginPasskey(
    options: Parameters<ReactAuth["loginPasskey"]>[0] = {},
  ): Promise<never> {
    await this.passkeys.get(
      { challenge: "Y2hhbGxlbmdl", allowCredentials: [] },
      { mediation: options.mediation, signal: options.signal },
    );
    throw new HttpError({ status: 401 }, { message: "Invalid passkey" });
  }
}

describe("AuthLogin and AuthMfaStep - passkeys", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const realmConfig = (passkeys: "optional" | "disabled") =>
    ({
      realmName: "default",
      authenticationMethods: [{ type: "CREDENTIALS", name: "credentials" }],
      settings: {
        username: "none",
        email: "required",
        phoneNumber: "none",
        registrationAllowed: true,
        resetPasswordAllowed: false,
        signIn:
          passkeys === "optional" ? ["password", "passkey"] : ["password"],
      },
    }) as unknown as RealmConfig;

  const identifierHint = () =>
    document
      .querySelector('input:not([type="password"])[autocomplete]')
      ?.getAttribute("autocomplete");

  const mount = async (
    node: ReactNode,
    supported = true,
    auth: typeof ReactAuth = OfflineReactAuth,
  ) => {
    alepha = Alepha.create()
      .with({ provide: PasskeyClient, use: MemoryPasskeyClient })
      .with({ provide: ReactAuth, use: auth })
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(AlephaReactAuth)
      .with(AlephaServerLinks);
    await alepha.start();
    const client = alepha.inject(MemoryPasskeyClient);
    client.supported = supported;
    const view = render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>{node}</DialogProvider>
      </AlephaContext.Provider>,
    );
    return { view, client };
  };

  it("offers the passkey button and appends webauthn to the identifier's hint", async () => {
    await mount(<AuthLogin realmConfig={realmConfig("optional")} />);

    expect(screen.getByText("Sign in with a passkey")).toBeTruthy();
    expect(identifierHint()).toBe("email webauthn");
    // axe: the login form with its passkey button (#Q3338).
    await expectAccessible();
  });

  it("starts the autofill ceremony on mount and aborts it on unmount", async () => {
    const { view, client } = await mount(
      <AuthLogin realmConfig={realmConfig("optional")} />,
    );
    await waitFor(() => expect(client.pending).toHaveLength(1));
    view.unmount();
    await waitFor(() => expect(client.calls.aborted).toBe(1));
    expect(client.pending).toHaveLength(0);
  });

  it("aborts the autofill before the button's ceremony, and a dismissal is quiet", async () => {
    const { client } = await mount(
      <AuthLogin realmConfig={realmConfig("optional")} />,
    );
    await waitFor(() => expect(client.pending).toHaveLength(1));
    client.cancelNext = true;

    fireEvent.click(screen.getByText("Sign in with a passkey"));

    await waitFor(() => expect(client.calls.get).toBe(1));
    expect(client.calls.aborted).toBe(1);
    // Dismissed: no error on the page, and the autofill starts again.
    expect(screen.queryByRole("alert")).toBeNull();
    await waitFor(() => expect(client.pending).toHaveLength(1));
  });

  it("shows no alert when the browser refuses the autofill, and the button keeps its own error", async () => {
    await mount(
      <AuthLogin realmConfig={realmConfig("optional")} />,
      true,
      RefusingAutofillReactAuth,
    );
    // The autofill was refused as the page mounted: nothing to say.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole("alert")).toBeNull();

    fireEvent.click(screen.getByText("Sign in with a passkey"));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "That passkey could not sign you in.",
    );
  });

  it("says a passkey picked from the autofill was refused", async () => {
    const { client } = await mount(
      <AuthLogin realmConfig={realmConfig("optional")} />,
      true,
      RefusedPasskeyReactAuth,
    );
    await waitFor(() => expect(client.pending).toHaveLength(1));

    await client.pickAutofill();

    expect((await screen.findByRole("alert")).textContent).toContain(
      "That passkey could not sign you in.",
    );
  });

  it("shows the code step when a passkey picked from the autofill owes a second factor", async () => {
    const { client } = await mount(
      <AuthLogin realmConfig={realmConfig("optional")} />,
      true,
      SecondFactorReactAuth,
    );
    await waitFor(() => expect(client.pending).toHaveLength(1));

    await client.pickAutofill();

    await screen.findByText("Verify");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("offers nothing when the realm has passkeys off", async () => {
    await mount(<AuthLogin realmConfig={realmConfig("disabled")} />);

    expect(screen.queryByText("Sign in with a passkey")).toBeNull();
    expect(identifierHint()).toBe("email");
  });

  it("offers nothing when the browser cannot use passkeys", async () => {
    await mount(<AuthLogin realmConfig={realmConfig("optional")} />, false);

    expect(screen.queryByText("Sign in with a passkey")).toBeNull();
  });

  it("offers a passkey beside the code field when the challenge allows it", async () => {
    await mount(
      <AuthMfaStep
        challenge={{ challenge: "c", methods: ["totp"], passkey: true }}
        onVerified={() => {}}
        onCancel={() => {}}
      />,
    );

    expect(screen.getByText("Use a passkey")).toBeTruthy();
    expect(screen.getByText("Verify")).toBeTruthy();
  });

  it("offers only the code when the challenge does not allow a passkey", async () => {
    await mount(
      <AuthMfaStep
        challenge={{ challenge: "c", methods: ["totp"], passkey: false }}
        onVerified={() => {}}
        onCancel={() => {}}
      />,
    );

    expect(screen.queryByText("Use a passkey")).toBeNull();
    expect(screen.getByText("Verify")).toBeTruthy();
  });
});
