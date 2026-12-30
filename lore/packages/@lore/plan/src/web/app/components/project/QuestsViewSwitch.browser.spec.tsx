import { ProjectShellRegistry } from "@lore/core/web";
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
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { questsViewAtom } from "../../atoms/questsViewAtom.ts";
import { WorkShell } from "../../shell/WorkShell.ts";
import QuestsViewSwitch from "./QuestsViewSwitch.tsx";

describe("QuestsViewSwitch", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  it("keeps the view chosen in the cookie atom", async () => {
    alepha = Alepha.create().with(AlephaReactI18n);
    await alepha.start();
    render(
      <AlephaContext.Provider value={alepha}>
        <QuestsViewSwitch />
      </AlephaContext.Provider>,
    );

    const [list, board] = screen.getAllByRole("radio");
    expect(list.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(board);
    expect(alepha.store.get(questsViewAtom)).toEqual({ view: "board" });
    await waitFor(() =>
      expect(board.getAttribute("aria-checked")).toBe("true"),
    );
  });

  it("is the header control of the Quests page, and of no other", () => {
    alepha = Alepha.create().with(WorkShell);
    const shell = alepha.inject(ProjectShellRegistry);

    expect(shell.headerControlFor("projectQuests")?.component).toBe(
      QuestsViewSwitch,
    );
    expect(shell.headerControlFor("projectQuest")).toBeUndefined();
  });
});
