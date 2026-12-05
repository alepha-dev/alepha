import { render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import type { MyIdentity, RealmConfig } from "alepha/api/users";
import { AlephaContext } from "alepha/react";
import { AlephaReactAuth } from "alepha/react/auth";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaServerLinks, LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { DialogProvider } from "../../core/useDialog.tsx";
import AccountSecurity from "../AccountSecurity.tsx";

/**
 * The Password row follows the realm's `signIn`: a realm that lists no
 * password offers neither "Set a password" nor "Change password", and a
 * password from before stays listed among the sign-in methods, removable.
 */
let realm: RealmConfig | undefined;
let identities: MyIdentity[] = [];

class Links extends LinkProvider {
  override client(): any {
    return new Proxy(
      {},
      {
        get: (_target, name: string) => {
          const action: any = async () => {
            if (name === "listMyIdentities") return identities;
            if (name === "getRealmConfig") return realm;
            return undefined;
          };
          action.can = () => true;
          return action;
        },
      },
    );
  }
}

const identity = (provider: string): MyIdentity =>
  ({
    id: globalThis.crypto.randomUUID(),
    provider,
    createdAt: "2026-01-01T00:00:00.000Z",
  }) as MyIdentity;

describe("AccountSecurity - the password row against signIn", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (signIn: string[] | undefined, rows: MyIdentity[]) => {
    realm = { settings: { signIn, mfa: { totp: "disabled" } } } as never;
    identities = rows;
    alepha = Alepha.create()
      .with({ provide: LinkProvider, use: Links })
      .with(AlephaReactI18n)
      .with(AlephaReactAuth)
      .with(AlephaServerLinks);
    await alepha.start();
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <AccountSecurity />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await screen.findByText("Sign-in methods");
  };

  it("offers a first password to an account a code created, on a code and password realm", async () => {
    await mount(["code", "password"], []);
    expect(await screen.findByText("Set a password")).toBeTruthy();
  });

  it("offers neither set nor change on a code-only realm", async () => {
    await mount(["code"], []);
    expect(screen.queryByText("Set a password")).toBeNull();
    expect(screen.queryByText("Change password")).toBeNull();
  });

  it("keeps a password from before listed and removable on a code-only realm, with no change", async () => {
    await mount(["code"], [identity("credentials"), identity("google")]);
    expect(screen.queryByText("Change password")).toBeNull();
    expect(await screen.findByLabelText("Remove credentials")).toBeTruthy();
  });

  it("reads a missing signIn as the password alone", async () => {
    await mount(undefined, [identity("credentials")]);
    expect(await screen.findByText("Change password")).toBeTruthy();
  });
});
