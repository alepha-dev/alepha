import { render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import type { RealmConfig } from "alepha/api/users";
import { AlephaContext } from "alepha/react";
import { AlephaReactAuth } from "alepha/react/auth";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { AlephaServerLinks } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { DialogProvider } from "../../core/useDialog.tsx";
import { AuthLogin } from "../AuthLogin.tsx";
import { AuthRegister } from "../AuthRegister.tsx";

/**
 * The "Continue with ..." buttons sit in one `flex-col gap-2` group on both
 * sign-in and registration, so they are 8px apart on each. On registration
 * they once went straight into the form's `gap-4` column and stood 16px
 * apart.
 */
describe("Auth forms - the social buttons", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const realmConfig = (external: string[]) =>
    ({
      realmName: "default",
      authenticationMethods: [
        { type: "CREDENTIALS", name: "credentials" },
        ...external.map((name) => ({ type: "OAUTH2", name })),
      ],
      settings: {
        username: "none",
        email: "required",
        phoneNumber: "none",
        registrationAllowed: true,
        resetPasswordAllowed: true,
      },
    }) as unknown as RealmConfig;

  const mount = async (node: ReactNode) => {
    alepha = Alepha.create()
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(AlephaReactAuth)
      .with(AlephaServerLinks);
    await alepha.start();
    return render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>{node}</DialogProvider>
      </AlephaContext.Provider>,
    );
  };

  /**
   * The element holding the social buttons, after checking they share it.
   */
  const groupOf = () => {
    const buttons = screen.getAllByRole("button", { name: /Continue with/ });
    expect(buttons).toHaveLength(3);
    const parent = buttons[0].parentElement;
    for (const button of buttons) {
      expect(button.parentElement).toBe(parent);
    }
    return parent as HTMLElement;
  };

  for (const [name, node] of [
    [
      "AuthLogin",
      () => (
        <AuthLogin realmConfig={realmConfig(["github", "google", "apple"])} />
      ),
    ],
    [
      "AuthRegister",
      () => (
        <AuthRegister
          realmConfig={realmConfig(["github", "google", "apple"])}
        />
      ),
    ],
  ] as const) {
    it(`groups them 8px apart on ${name}`, async () => {
      await mount(node());

      const group = groupOf();
      expect(group.className).toContain("flex-col");
      expect(group.className).toContain("gap-2");
      expect(group.className).not.toContain("gap-4");
    });
  }

  it("draws no empty group on AuthRegister without a social method", async () => {
    await mount(<AuthRegister realmConfig={realmConfig([])} />);

    expect(screen.queryByRole("button", { name: /Continue with/ })).toBeNull();
    expect(document.querySelector("div.flex.flex-col.gap-2:empty")).toBeNull();
  });
});
