import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { DataTable } from "../DataTable.tsx";

interface Row {
  id: number;
  title: string;
}

const columns = {
  title: { label: "Title", cell: (r: Row) => r.title },
};

/**
 * A row action's `shortcut` is the key that runs it, drawn as a keycap
 * like every other key in the kit, apart from the muted `hint` note.
 */
describe("DataTable (row action shortcut)", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const openMenu = async (
    actions: Parameters<typeof DataTable<Row>>[0]["rowActions"],
  ) => {
    alepha = Alepha.create().with(AlephaReactRouter).with(AlephaReactI18n);
    await alepha.start();
    render(
      <AlephaContext.Provider value={alepha}>
        <DataTable<Row>
          data={[{ id: 1, title: "Alpha" }]}
          columns={columns}
          rowActions={actions}
        />
      </AlephaContext.Provider>,
    );
    const trigger = await waitFor(() =>
      screen.getByRole("button", { name: "Open row actions" }),
    );
    fireEvent.click(trigger);
    return await waitFor(() => {
      const items = document.querySelectorAll('[role="menuitem"]');
      expect(items.length).toBeGreaterThan(1);
      return Array.from(items) as HTMLElement[];
    });
  };

  it("draws the shortcut as a Kbd and the hint as text", async () => {
    const items = await openMenu(() => [
      { label: "Acknowledge", shortcut: () => "A", onClick: () => {} },
      { label: "Archive", hint: () => "Not yet", onClick: () => {} },
    ]);
    const ack = items.find((it) => it.textContent?.includes("Acknowledge"));
    const kbd = ack?.querySelector('kbd[data-slot="row-action-shortcut"]');
    expect(kbd?.textContent).toBe("A");

    const archive = items.find((it) => it.textContent?.includes("Archive"));
    expect(archive?.querySelector("kbd")).toBeNull();
    expect(archive?.textContent).toContain("Not yet");
  });
});
