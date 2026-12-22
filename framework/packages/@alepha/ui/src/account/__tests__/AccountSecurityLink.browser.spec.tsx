import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import type { MyIdentity, RealmConfig } from "alepha/api/users";
import { AlephaContext } from "alepha/react";
import { AlephaReactAuth, ReactAuthTransport } from "alepha/react/auth";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaServerLinks, LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { Toaster } from "../../core/Toaster.tsx";
import { DialogProvider } from "../../core/useDialog.tsx";
import AccountSecurity from "../AccountSecurity.tsx";

let realm: RealmConfig | undefined;
let identities: MyIdentity[] = [];
let calls: unknown[] = [];

class Links extends LinkProvider {
  override client(): any {
    return new Proxy(
      {},
      {
        get: (_target, name: string) => {
          const action: any = async (input: unknown) => {
            if (name === "listMyIdentities") return identities;
            if (name === "getRealmConfig") return realm;
            if (name === "linkMyIdentity") {
              calls.push(input);
              return { url: "#apple" };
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

class NativeTransport extends ReactAuthTransport {
  override readonly cookies = false;
}

const identity = (provider: string): MyIdentity =>
  ({
    id: globalThis.crypto.randomUUID(),
    provider,
    createdAt: "2026-01-01T00:00:00.000Z",
  }) as MyIdentity;

describe("AccountSecurity - connecting a provider", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  beforeEach(() => {
    calls = [];
    window.history.replaceState(null, "", "/acme/quests?view=list");
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (rows: MyIdentity[], native = false) => {
    realm = {
      authenticationMethods: [
        { type: "CREDENTIALS", name: "credentials" },
        { type: "OIDC", name: "google" },
        { type: "OIDC", name: "apple" },
      ],
      settings: { mfa: { totp: "disabled" } },
    } as never;
    identities = rows;
    alepha = Alepha.create().with({ provide: LinkProvider, use: Links });
    if (native) {
      alepha.with({ provide: ReactAuthTransport, use: NativeTransport });
    }
    alepha.with(AlephaReactI18n).with(AlephaReactAuth).with(AlephaServerLinks);
    await alepha.start();
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <AccountSecurity />
          <Toaster />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await screen.findByText("Sign-in methods");
  };

  it("offers the realm's providers the account does not have", async () => {
    await mount([identity("google")]);
    expect(screen.getByLabelText("Connect Apple")).toBeTruthy();
    expect(screen.queryByLabelText("Connect Google")).toBeNull();
    expect(screen.queryByLabelText("Connect Password")).toBeNull();
  });

  it("leaves for the provider and comes back on this page's account", async () => {
    await mount([identity("google")]);
    fireEvent.click(screen.getByLabelText("Connect Apple"));
    await waitFor(() =>
      expect(calls).toEqual([
        {
          body: {
            provider: "apple",
            proof: undefined,
            redirect: "/acme/quests?view=list&account=security",
          },
        },
      ]),
    );
  });

  it("asks for the password of an account that has one", async () => {
    await mount([identity("credentials")]);
    fireEvent.click(screen.getByLabelText("Connect Apple"));
    const password = await screen.findByLabelText("Current password");
    expect(calls).toEqual([]);

    fireEvent.change(password, { target: { value: "secret" } });
    fireEvent.click(screen.getByText("Continue"));
    await waitFor(() =>
      expect(calls).toMatchObject([
        { body: { provider: "apple", proof: { currentPassword: "secret" } } },
      ]),
    );
  });

  it("offers none to a client with no cookie session", async () => {
    await mount([identity("google")], true);
    expect(screen.queryByLabelText("Connect Apple")).toBeNull();
  });

  it("says a refusal once, in its own words", async () => {
    window.history.replaceState(null, "", "/?link_error=taken&view=list");
    await mount([identity("google")]);
    expect(
      await screen.findByText("It already signs in another account."),
    ).toBeTruthy();
    expect(window.location.search).toBe("?view=list");
  });
});
