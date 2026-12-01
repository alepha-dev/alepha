import { render, screen, waitFor } from "@testing-library/react";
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
 * A page holding its rows itself (static mode) used to have two bad choices
 * while they loaded: mount the table late, so the page popped in after its
 * data, or hand it `[]`, so "No items" flashed before the rows. `loading`
 * draws the table at once, header and skeleton rows, never the empty state.
 */
describe("DataTable (static mode, loading)", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (rows: Row[] | undefined) => {
    alepha = Alepha.create().with(AlephaReactRouter).with(AlephaReactI18n);
    await alepha.start();
    const ui = (value: Row[] | undefined) => (
      <AlephaContext.Provider value={alepha}>
        <DataTable<Row>
          data={value ?? []}
          loading={value === undefined}
          columns={columns}
        />
      </AlephaContext.Provider>
    );
    const view = render(ui(rows));
    return { ...view, arrive: (next: Row[]) => view.rerender(ui(next)) };
  };

  it("draws the header and skeleton rows, not the empty state, while loading", async () => {
    const { container } = await mount(undefined);

    expect(screen.getByText("Title")).toBeTruthy();
    expect(
      container.querySelectorAll('[data-slot="skeleton"]').length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText("No items")).toBeNull();
  });

  it("fills in the rows when they arrive", async () => {
    const { arrive, container } = await mount(undefined);

    arrive([{ id: 1, title: "First" }]);

    await waitFor(() => expect(screen.getByText("First")).toBeTruthy());
    expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBe(0);
  });

  it("shows the empty state once an empty answer arrives", async () => {
    const { arrive } = await mount(undefined);

    arrive([]);

    await waitFor(() => expect(screen.getByText("No items")).toBeTruthy());
  });
});
