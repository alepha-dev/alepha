import { render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import type { RealmConfig } from "alepha/api/users";
import { AlephaContext } from "alepha/react";
import { AlephaReactAuth } from "alepha/react/auth";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { AlephaServerLinks } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { DialogProvider } from "../../core/useDialog.tsx";
import { AuthLogin } from "../AuthLogin.tsx";
import { type AuthLoginSlotProps, AuthLoginSlots } from "../AuthLoginSlots.ts";

/**
 * What a module puts under the sign-in card (#Q4600): demo accounts, a
 * notice. Filled from a module's `register`, shown with no change to the
 * app's own code, and absent when nothing filled it.
 */
describe("AuthLogin - the slots below the card", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const realmConfig = {
    realmName: "default",
    authenticationMethods: [{ type: "CREDENTIALS", name: "credentials" }],
    settings: {
      username: "none",
      email: "required",
      phoneNumber: "none",
      registrationAllowed: false,
      resetPasswordAllowed: false,
    },
  } as unknown as RealmConfig;

  const DemoAccounts = (props: AuthLoginSlotProps) => (
    <p data-testid="demo-accounts">{`then ${props.redirect}`}</p>
  );

  const PersonaPicker = (props: AuthLoginSlotProps) => (
    <p data-testid="persona-picker">{`then ${props.redirect}`}</p>
  );

  const mount = async (fill: boolean) => {
    alepha = Alepha.create()
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(AlephaReactAuth)
      .with(AlephaServerLinks);
    if (fill) {
      alepha.inject(AuthLoginSlots).below.push(DemoAccounts);
      alepha.inject(AuthLoginSlots).methods.push(PersonaPicker);
    }
    await alepha.start();
    return render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <AuthLogin realmConfig={realmConfig} />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
  };

  it("renders what a module registered, with the redirect", async () => {
    await mount(true);
    expect(screen.getByTestId("demo-accounts").textContent).toBe("then /");
  });

  it("renders another way to sign in inside the card, and the rest below it", async () => {
    await mount(true);
    const inside = screen.getByTestId("persona-picker");
    expect(inside.textContent).toBe("then /");
    expect(inside.closest('[data-slot="card"]')).not.toBeNull();
    expect(
      screen.getByTestId("demo-accounts").closest('[data-slot="card"]'),
    ).toBeNull();
  });

  it("renders nothing more when no module registered anything", async () => {
    await mount(false);
    expect(screen.queryByTestId("demo-accounts")).toBeNull();
    expect(screen.queryByTestId("persona-picker")).toBeNull();
  });
});
