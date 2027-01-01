import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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

describe("AuthLogin - test accounts", () => {
  let alepha: Alepha | undefined;
  const posted: HTMLFormElement[] = [];
  // Caught before jsdom would navigate.
  const onSubmit = (event: Event) => {
    event.preventDefault();
    posted.push(event.target as HTMLFormElement);
  };

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    document.removeEventListener("submit", onSubmit);
    posted.length = 0;
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (config: Partial<RealmConfig> = {}) => {
    alepha = Alepha.create()
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(AlephaReactAuth)
      .with(AlephaServerLinks);
    await alepha.start();
    document.addEventListener("submit", onSubmit);
    const realmConfig = {
      realmName: "users",
      authenticationMethods: [{ type: "CREDENTIALS", name: "credentials" }],
      settings: {
        username: "none",
        email: "required",
        phoneNumber: "none",
        registrationAllowed: false,
        resetPasswordAllowed: false,
      },
      ...config,
    } as unknown as RealmConfig;
    return render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <AuthLogin realmConfig={realmConfig} />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
  };

  const testAccounts = [
    { id: "41", name: "Léa Martin", title: "Shop manager" },
    { id: "ada", name: "Ada" },
  ];

  it("shows nothing when the realm config lists none", async () => {
    await mount();
    expect(screen.queryByText("Use a test account")).toBeNull();
    expect(screen.queryByText("OR")).toBeNull();
  });

  it("posts the account picked, with where to land", async () => {
    await mount({ testAccounts });
    expect(screen.getAllByText("OR")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Use a test account" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Léa/ }));

    await waitFor(() => expect(posted).toHaveLength(1));
    const form = posted[0]!;
    expect(form.getAttribute("method")).toBe("post");
    expect(form.getAttribute("action")).toBe("/_auth/test-account");
    expect(Object.fromEntries(new FormData(form))).toEqual({
      account: "41",
      redirect: "/",
    });
  });

  it("joins the external providers under the one divider", async () => {
    await mount({
      testAccounts,
      authenticationMethods: [
        { type: "CREDENTIALS", name: "credentials" },
        { type: "OAUTH2", name: "github" },
      ],
    });
    expect(screen.getAllByText("OR")).toHaveLength(1);
  });
});
