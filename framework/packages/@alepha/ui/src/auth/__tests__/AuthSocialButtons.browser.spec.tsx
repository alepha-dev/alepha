import { render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import type { RealmConfig } from "alepha/api/users";
import { AlephaContext } from "alepha/react";
import { AlephaReactAuth } from "alepha/react/auth";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { AlephaServerLinks } from "alepha/server/links";
import { expectAccessible, setupJsdomMocks } from "alepha/testing/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { DialogProvider } from "../../core/useDialog.tsx";
import { AuthLogin } from "../AuthLogin.tsx";
import { AuthRegister } from "../AuthRegister.tsx";

/**
 * The external providers, drawn by one component on sign-in and on both
 * register pages: a sentence for one, logo and name for two, logos alone on
 * one line from three.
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

  const pages: Array<[string, (config: RealmConfig) => ReactNode]> = [
    ["AuthLogin", (config) => <AuthLogin realmConfig={config} />],
    ["AuthRegister", (config) => <AuthRegister realmConfig={config} />],
    [
      "AuthRegister on an email-code realm",
      (config) => (
        <AuthRegister
          realmConfig={{
            ...config,
            settings: { ...config.settings, signIn: ["code"] },
          }}
        />
      ),
    ],
  ];

  const buttons = () =>
    screen.getAllByRole("button", { name: /^Continue with / });
  const group = () => {
    const el = document.querySelector("[data-slot=auth-providers]");
    for (const button of buttons()) {
      expect(button.parentElement).toBe(el);
    }
    return el as HTMLElement;
  };

  for (const [page, node] of pages) {
    describe(`on ${page}`, () => {
      it("shows three providers as logos on one line, each still named", async () => {
        await mount(node(realmConfig(["google", "github", "apple"])));

        expect(buttons().map((it) => it.getAttribute("aria-label"))).toEqual([
          "Continue with Google",
          "Continue with GitHub",
          "Continue with Apple",
        ]);
        expect(group().textContent).toBe("");
        // What `AuthFormColumn` sizes for a thumb on a phone.
        for (const button of buttons()) {
          expect(button.dataset.slot).toBe("button");
        }
        expect(group().className).not.toContain("flex-col");
        await expectAccessible();
      });

      it("shows two side by side with their name", async () => {
        await mount(node(realmConfig(["google", "github"])));

        expect(buttons().map((it) => it.textContent)).toEqual([
          "Google",
          "GitHub",
        ]);
        expect(group().className).not.toContain("flex-col");
      });

      it("says the whole sentence for one", async () => {
        await mount(node(realmConfig(["github"])));

        expect(buttons().map((it) => it.textContent)).toEqual([
          "Continue with GitHub",
        ]);
      });
    });
  }

  it("keeps the sentences, stacked, when one of three has no logo of its own", async () => {
    await mount(
      <AuthLogin realmConfig={realmConfig(["google", "github", "acme"])} />,
    );

    expect(buttons().map((it) => it.textContent)).toEqual([
      "Continue with Google",
      "Continue with GitHub",
      "Continue with Acme",
    ]);
    expect(group().className).toContain("flex-col");
  });

  it("draws no empty group on AuthRegister without a social method", async () => {
    await mount(<AuthRegister realmConfig={realmConfig([])} />);

    expect(screen.queryByRole("button", { name: /Continue with/ })).toBeNull();
    expect(document.querySelector("[data-slot=auth-providers]")).toBeNull();
  });
});
