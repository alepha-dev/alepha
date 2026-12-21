import { I18n } from "@lore/core/web";
import { fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { describe, it } from "vitest";

import { folioTextSizeAtom } from "../../../../atoms/folioTextSizeAtom.ts";
import { RememberI18n } from "../../../../services/RememberI18n.ts";
import type { FolioActionHandlers } from "../useFolioActions.ts";
import type { FolioActionState } from "./folioMenuModel.ts";
import FolioMoreMenu from "./FolioMoreMenu.tsx";

/**
 * Every action is a no-op here: what this file tests is the reading-size
 * radio group, which writes an atom rather than dispatching an action.
 */
const noHandlers = new Proxy({} as FolioActionHandlers, {
  get: () => () => {},
});

const anOpenFolio: FolioActionState = {
  locked: false,
  isNew: false,
  dirty: false,
  isProtected: false,
  isPinned: false,
  editing: false,
};

describe("the folio menu's reading size", () => {
  const mount = async (state: FolioActionState = anOpenFolio) => {
    const alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(I18n)
      .with(RememberI18n);
    await alepha.start();

    render(
      <AlephaContext.Provider value={alepha}>
        <FolioMoreMenu handlers={noHandlers} state={state} mode="view" />
      </AlephaContext.Provider>,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "More actions" }),
    );
    await screen.findByRole("menuitem", { name: /Focus mode/ });

    return alepha;
  };

  const openTextSize = async () => {
    fireEvent.click(screen.getByRole("menuitem", { name: "Text size" }));
  };

  it("offers three levels and marks the stored one", async ({ expect }) => {
    const alepha = await mount();
    await openTextSize();

    const levels = await screen.findAllByRole("menuitemradio");
    expect(levels.map((item) => item.textContent)).toEqual([
      "Small",
      "Medium",
      "Large",
    ]);
    // Level 3 is the default, and it is what the folio has always rendered
    // at — the option has to open already showing that.
    expect(levels[2]?.getAttribute("aria-checked")).toBe("true");
    expect(alepha.store.get(folioTextSizeAtom).level).toBe(3);
  });

  it("stores the level the reader picks", async ({ expect }) => {
    const alepha = await mount();
    await openTextSize();

    fireEvent.click(
      await screen.findByRole("menuitemradio", { name: "Small" }),
    );

    expect(alepha.store.get(folioTextSizeAtom).level).toBe(1);
  });

  it("is absent with no folio open, where there is no text to resize", async ({
    expect,
  }) => {
    await mount({ ...anOpenFolio, noFolio: true });

    expect(screen.queryByRole("menuitem", { name: "Text size" })).toBeNull();
  });
});

describe("the folio menu on a table", () => {
  it("names the export for what a table leaves as", async ({ expect }) => {
    const alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(I18n)
      .with(RememberI18n);
    await alepha.start();
    render(
      <AlephaContext.Provider value={alepha}>
        <FolioMoreMenu
          handlers={noHandlers}
          state={{ ...anOpenFolio, isTable: true }}
          mode="view"
        />
      </AlephaContext.Provider>,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "More actions" }),
    );
    expect(
      await screen.findByRole("menuitem", { name: "Export as .csv" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("menuitem", { name: "Export as .md" }),
    ).toBeNull();
  });
});
