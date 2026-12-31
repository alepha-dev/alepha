import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { questsViewAtom } from "../../atoms/questsViewAtom.ts";
import QuestsPlate from "./QuestsPlate.tsx";

describe("QuestsPlate", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  it("keeps the view chosen on its tabs in the cookie atom", async () => {
    alepha = Alepha.create().with(AlephaReactI18n).with(AlephaReactRouter);
    await alepha.start();
    render(
      <AlephaContext.Provider value={alepha}>
        <QuestsPlate />
      </AlephaContext.Provider>,
    );

    const selected = () =>
      screen
        .getAllByRole("tab")
        .map((it) => it.getAttribute("aria-selected") === "true");
    expect(selected()).toEqual([true, false]);
    fireEvent.click(screen.getAllByRole("tab")[1]!);
    expect(alepha.store.get(questsViewAtom)).toEqual({ view: "board" });
    await waitFor(() => expect(selected()).toEqual([false, true]));
  });

  it("leaves its tabs out on a phone", async () => {
    alepha = Alepha.create().with(AlephaReactI18n).with(AlephaReactRouter);
    await alepha.start();
    const { container } = render(
      <AlephaContext.Provider value={alepha}>
        <QuestsPlate />
      </AlephaContext.Provider>,
    );

    expect(
      container.querySelector('[data-slot="plate-band"]')!.className,
    ).toContain("max-md:hidden");
  });
});
