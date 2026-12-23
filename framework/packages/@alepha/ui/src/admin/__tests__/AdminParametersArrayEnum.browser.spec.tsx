import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { DialogProvider } from "../../core/useDialog.tsx";
import { AdminParametersEditorPane } from "../AdminParametersEditorPane.tsx";

/**
 * A realm-like parameter whose `signIn` is an array of a closed set, saved
 * with one value (#Q4826): the editor must offer the other two.
 */
class Links extends LinkProvider {
  public saved: Record<string, unknown>[] = [];

  override client(): any {
    const actions: Record<string, any> = {
      getCurrent: async () => ({
        schema: {
          type: "object",
          properties: {
            signIn: {
              type: "array",
              minItems: 1,
              default: ["password"],
              items: { type: "string", enum: ["code", "password", "passkey"] },
            },
          },
          required: ["signIn"],
        },
        defaultValue: { signIn: ["password"] },
        currentValue: { signIn: ["password"] },
      }),
      createVersion: async (args: { body: { content: any } }) => {
        this.saved.push(args.body.content);
        return {};
      },
    };
    return new Proxy({} as Record<string, unknown>, {
      get: (_target, key: string) => {
        const action: any = actions[key] ?? (async () => ({}));
        action.can = () => true;
        return action;
      },
    });
  }
}

describe("AdminParametersEditorPane on an array of a closed set", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  it("offers every value, not only the saved one, and saves what is picked", async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: Links })
      .with(AlephaReact)
      .with(AlephaReactI18n);
    await alepha.start();
    const links = alepha.inject(Links);
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <AdminParametersEditorPane
            name="api.realms.users"
            reloadKey={0}
            onSaved={() => {}}
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    // A short closed set is drawn whole, as toggles (#Q6245).
    const code = await waitFor(() =>
      screen.getByRole("button", { name: "Code" }),
    );
    const passkey = screen.getByRole("button", { name: "Passkey" });
    const password = screen.getByRole("button", { name: "Password" });
    expect(
      [code, password, passkey].map((it) => it.getAttribute("aria-pressed")),
    ).toEqual(["false", "true", "false"]);

    fireEvent.click(code);
    fireEvent.click(passkey);

    const save = screen.getByRole("button", { name: /Save new version/ });
    await waitFor(() => expect(save.hasAttribute("disabled")).toBe(false));
    fireEvent.click(save);
    // Saving opens the dialog that collects tags and an activation date.
    const confirm = await waitFor(() => {
      const button = screen
        .getAllByRole("dialog")
        .flatMap((dialog) => [...dialog.querySelectorAll("button")])
        .find((b) => /Save new version/.test(b.textContent ?? ""));
      expect(button).toBeDefined();
      return button!;
    });
    await act(async () => {
      fireEvent.click(confirm);
    });
    await waitFor(() => expect(links.saved).toHaveLength(1));
    expect(links.saved[0]).toEqual({
      signIn: ["code", "password", "passkey"],
    });
  });
});
