import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha } from "alepha";
import type {
  MyIdentity,
  PasskeyProofKind,
  RealmConfig,
} from "alepha/api/users";
import { AlephaContext } from "alepha/react";
import {
  AlephaReactAuth,
  type PasskeyCeremonyResult,
  PasskeyClient,
} from "alepha/react/auth";
import { AlephaReactI18n } from "alepha/react/i18n";
import type { AuthenticationResponseJson } from "alepha/security";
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
let proof: PasskeyProofKind = "none";
let writes: string[] = [];

/**
 * A device whose prompt stays open until the spec answers it.
 */
class PromptClient extends PasskeyClient {
  public answer?: (
    result: PasskeyCeremonyResult<AuthenticationResponseJson>,
  ) => void;

  public override isSupported(): boolean {
    return true;
  }

  public override get(): Promise<
    PasskeyCeremonyResult<AuthenticationResponseJson>
  > {
    return new Promise((resolve) => {
      this.answer = resolve;
    });
  }
}

class Links extends LinkProvider {
  override client(): any {
    return new Proxy(
      {},
      {
        get: (_target, name: string) => {
          const action: any = async () => {
            if (name === "listMyIdentities") return identities;
            if (name === "getRealmConfig") return realm;
            if (name === "getMyPasskeys") return { proof, items: [] };
            if (name === "setMyFirstPassword") writes.push(name);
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
    proof = "none";
    writes = [];
  });

  const mount = async (signIn: string[] | undefined, rows: MyIdentity[]) => {
    realm = { settings: { signIn, mfa: { totp: "disabled" } } } as never;
    identities = rows;
    alepha = Alepha.create()
      .with({ provide: LinkProvider, use: Links })
      .with({ provide: PasskeyClient, use: PromptClient })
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

  describe("the wait for the passkey", () => {
    const waiting = /^Confirm with your passkey to/;

    /**
     * The dialog, submitted, with the browser's prompt open.
     */
    const submitted = async () => {
      fireEvent.click(await screen.findByText("Set a password"));
      const dialog = within(await screen.findByRole("dialog"));
      expect(dialog.queryByText(waiting)).toBeNull();
      for (const label of [/^New password/, /^Confirm new password/]) {
        fireEvent.change(dialog.getByLabelText(label), {
          target: { value: "Correct-Horse-1" },
        });
      }
      const submit = dialog.getByRole("button", { name: "Set a password" });
      fireEvent.click(submit);
      const client = alepha!.inject(PromptClient);
      await waitFor(() => expect(client.answer).toBeTruthy());
      return { dialog, submit: submit as HTMLButtonElement, client };
    };

    it("says it waits for the passkey, and leaves the form usable when the prompt is dismissed", async () => {
      proof = "passkey";
      await mount(["code", "password"], []);
      const { dialog, submit, client } = await submitted();

      expect(dialog.getByRole("status").textContent).toBe(
        "Confirm with your passkey to set the password.",
      );
      expect(submit.disabled).toBe(true);

      await act(async () => client.answer!({ ok: false, reason: "cancelled" }));
      await waitFor(() => expect(submit.disabled).toBe(false));
      expect(dialog.queryByText(waiting)).toBeNull();
      expect(
        (dialog.getByLabelText(/^New password/) as HTMLInputElement).value,
      ).toBe("Correct-Horse-1");
      expect(writes).toEqual([]);

      // The same form asks again.
      client.answer = undefined;
      fireEvent.click(submit);
      await dialog.findByText(waiting);
    });

    it("drops the line once the passkey answered", async () => {
      proof = "passkey";
      await mount(["code", "password"], []);
      const { client } = await submitted();

      await act(async () => client.answer!({ ok: true, value: {} as never }));
      await waitFor(() => expect(writes).toEqual(["setMyFirstPassword"]));
      expect(screen.queryByText(waiting)).toBeNull();
    });

    it("never shows it to an account that owes no proof", async () => {
      await mount(["code", "password"], []);
      fireEvent.click(await screen.findByText("Set a password"));
      const dialog = within(await screen.findByRole("dialog"));
      for (const label of [/^New password/, /^Confirm new password/]) {
        fireEvent.change(dialog.getByLabelText(label), {
          target: { value: "Correct-Horse-1" },
        });
      }
      fireEvent.click(dialog.getByRole("button", { name: "Set a password" }));
      await waitFor(() => expect(writes).toEqual(["setMyFirstPassword"]));
      expect(alepha!.inject(PromptClient).answer).toBeUndefined();
      expect(screen.queryByText(waiting)).toBeNull();
    });
  });
});
