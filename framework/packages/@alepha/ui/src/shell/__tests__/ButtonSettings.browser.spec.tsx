import { act, fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import {
  AlephaReactUi,
  type UiTheme,
  uiAtom,
  uiThemeListAtom,
} from "alepha/react/ui";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  ButtonSettings,
  type ButtonSettingsProps,
} from "../ButtonSettings.tsx";

/**
 * Where the settings go. Signed out there is no menu, so they are buttons;
 * signed in they move into the account menu unless `placement="buttons"`
 * keeps them out.
 *
 * Only display mode is asserted as a control: language and theme hide
 * themselves at one registered option, and this container registers one of
 * each.
 */
describe("ButtonSettings", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (options: {
    signedIn: boolean;
    props?: ButtonSettingsProps;
  }) => {
    alepha = Alepha.create()
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(AlephaReactUi);
    if (options.signedIn) {
      alepha.store.set("alepha.security.user", {
        id: "u-1",
        email: "ada@example.com",
      });
    }
    await alepha.start();

    return render(
      <AlephaContext.Provider value={alepha}>
        <ButtonSettings {...options.props} />
      </AlephaContext.Provider>,
    );
  };

  const openMenu = () => {
    fireEvent.click(screen.getByLabelText("Account menu"));
  };

  it("draws the settings as buttons beside sign-in when signed out", async () => {
    await mount({ signedIn: false });

    expect(screen.getByLabelText("Display Mode")).toBeTruthy();
    expect(screen.getByLabelText("Sign in")).toBeTruthy();
  });

  it("draws one button and moves the settings into its menu when signed in", async () => {
    await mount({ signedIn: true });

    expect(screen.queryByLabelText("Display Mode")).toBeNull();

    openMenu();

    expect(
      await screen.findByRole("menuitem", { name: "Display Mode" }),
    ).toBeTruthy();
    expect(screen.getByText("ada@example.com")).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Logout" })).toBeTruthy();
  });

  it("keeps the settings as buttons when placement is 'buttons'", async () => {
    await mount({ signedIn: true, props: { placement: "buttons" } });

    expect(screen.getByLabelText("Display Mode")).toBeTruthy();

    openMenu();

    expect(
      await screen.findByRole("menuitem", { name: "Logout" }),
    ).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Display Mode" })).toBeNull();
  });

  it("names the display-mode submenu and its options from labels", async () => {
    await mount({
      signedIn: true,
      props: {
        labels: {
          colorMode: "Mode d'affichage",
          colorModeSystem: "Système",
          colorModeDark: "Sombre",
          colorModeLight: "Clair",
        },
      },
    });

    openMenu();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Mode d'affichage" }),
    );

    expect(
      await screen.findByRole("menuitemradio", { name: "Système" }),
    ).toBeTruthy();
    expect(screen.getByRole("menuitemradio", { name: "Sombre" })).toBeTruthy();
    expect(screen.getByRole("menuitemradio", { name: "Clair" })).toBeTruthy();
  });

  it("leaves the colour-blind toggle out unless the app opts in", async () => {
    await mount({ signedIn: false });

    expect(screen.queryByLabelText("Colour-blind mode")).toBeNull();
  });

  it("draws the colour-blind toggle beside display mode with vision", async () => {
    await mount({ signedIn: false, props: { vision: true } });

    expect(screen.getByLabelText("Colour-blind mode")).toBeTruthy();
  });

  it("keeps colour-blind mode out of the signed-in menu: it lives on the account page", async () => {
    await mount({ signedIn: true });
    // No button either: signed in, the settings are not drawn as buttons.
    expect(screen.queryByLabelText("Colour-blind mode")).toBeNull();

    openMenu();
    // The menu is open (its display-mode submenu is there) and has no such item.
    expect(
      await screen.findByRole("menuitem", { name: "Display Mode" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("menuitemcheckbox", { name: "Colour-blind mode" }),
    ).toBeNull();
    expect(screen.queryByText("Colour-blind mode")).toBeNull();
  });

  it("keeps the colour-blind button when placement is 'buttons'", async () => {
    await mount({
      signedIn: true,
      props: { placement: "buttons", vision: true },
    });

    const button = screen.getByLabelText("Colour-blind mode");
    await act(async () => fireEvent.click(button));

    expect(alepha!.store.get(uiAtom).vision).toBe("cvd");
  });

  it("names the colour-blind button from labels", async () => {
    await mount({
      signedIn: false,
      props: { vision: true, labels: { vision: "Mode daltonien" } },
    });

    expect(screen.getByLabelText("Mode daltonien")).toBeTruthy();
  });

  describe("the user's own themes", () => {
    const SWATCH = ["#111111", "#222222", "#333333", "#444444"];
    const APP: UiTheme[] = [
      { id: "default", label: "Neutral", swatch: SWATCH },
      { id: "mona", label: "Mona", swatch: SWATCH },
    ];
    const COPPER: UiTheme = {
      id: "c1",
      label: "Copper",
      base: "mona",
      swatch: SWATCH,
    };

    const openThemes = async (
      themes: UiTheme[],
      theme: string,
      props: ButtonSettingsProps = {},
    ) => {
      await mount({ signedIn: true, props });
      await act(async () => {
        alepha!.store.set(uiThemeListAtom, themes);
        alepha!.store.set(uiAtom, { ...uiAtom.options.default!, theme });
      });
      openMenu();
      fireEvent.click(await screen.findByRole("menuitem", { name: "Theme" }));
      await screen.findByRole("menuitemradio", { name: "Neutral" });
    };

    it("groups them after the app's, with a swatch and the check", async () => {
      await openThemes([COPPER, ...APP], "c1");

      const group = screen.getByRole("group", { name: "Your themes" });
      const radios = screen.getAllByRole("menuitemradio");
      expect(radios.map((it) => it.textContent)).toEqual([
        "Neutral",
        "Mona",
        "Copper",
      ]);
      const mine = screen.getByRole("menuitemradio", { name: "Copper" });
      expect(group.contains(mine)).toBe(true);
      expect(group.contains(radios[1]!)).toBe(false);
      expect(mine.getAttribute("aria-checked")).toBe("true");
      expect(mine.querySelectorAll("[style*=background]")).toHaveLength(4);
      // No action given, so none offered.
      expect(screen.queryByRole("menuitem", { name: /Edit|New/ })).toBeNull();
    });

    it("calls the app to create one, and to edit the selected one", async () => {
      const calls: string[] = [];
      const props = {
        onCreateTheme: () => calls.push("create"),
        onEditTheme: (it: UiTheme) => calls.push(`edit ${it.id}`),
      };
      await openThemes([...APP, COPPER], "c1", props);

      fireEvent.click(screen.getByRole("menuitem", { name: "Edit Copper…" }));
      expect(calls).toEqual(["edit c1"]);

      openMenu();
      fireEvent.click(await screen.findByRole("menuitem", { name: "Theme" }));
      const create = await screen.findByRole("menuitem", {
        name: "New custom theme…",
      });
      await act(async () => create.focus());
      fireEvent.keyDown(create, { key: "Enter" });
      fireEvent.keyUp(create, { key: "Enter" });
      expect(calls).toEqual(["edit c1", "create"]);
    });

    it("offers no edit while a theme of the app is selected", async () => {
      await openThemes([...APP, COPPER], "mona", {
        onCreateTheme: () => {},
        onEditTheme: () => {},
      });

      expect(screen.queryByRole("menuitem", { name: /^Edit/ })).toBeNull();
      expect(
        screen.getByRole("menuitem", { name: "New custom theme…" }),
      ).toBeTruthy();
    });

    it("leaves the menu of an app without either as it was", async () => {
      await openThemes(APP, "mona");

      expect(screen.queryByText("Your themes")).toBeNull();
      const menu = screen
        .getByRole("menuitemradio", { name: "Mona" })
        .closest('[role="menu"]')!;
      expect(menu.querySelectorAll('[role="separator"]')).toHaveLength(0);
      expect(menu.querySelectorAll('[role="menuitem"]')).toHaveLength(0);
    });
  });
});
