import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { DataTable } from "../DataTable.tsx";
import type { DataTableSortMenu, SortState } from "../dataTableTypes.ts";

interface Row {
  id: number;
  title: string;
}

const rows: Row[] = [
  { id: 1, title: "Beta" },
  { id: 2, title: "Alpha" },
  { id: 3, title: "Gamma" },
];

const columns = {
  title: { label: "Title", sortable: true, cell: (r: Row) => r.title },
};

const sortMenu: DataTableSortMenu = {
  items: [
    { label: "As entered", sort: null },
    { label: "A to Z", sort: { field: "title", direction: "asc" } },
    { label: "Z to A", sort: { field: "title", direction: "desc" } },
  ],
  footer: "Titles are compared letter by letter.",
};

/**
 * The toolbar's sort menu: a "Sort: <name>" button over the named orders a
 * page declares, going through the table's own sort state.
 */
describe("DataTable (sort menu)", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
    window.localStorage.clear();
  });

  const mount = async (ui: React.ReactNode) => {
    alepha = Alepha.create().with(AlephaReactRouter).with(AlephaReactI18n);
    await alepha.start();
    render(
      <AlephaContext.Provider value={alepha}>{ui}</AlephaContext.Provider>,
    );
    await waitFor(() => expect(screen.getByText("Alpha")).toBeTruthy());
  };

  const titles = () =>
    Array.from(document.querySelectorAll("tbody tr[data-row-key]")).map(
      (row) => row.textContent,
    );

  it("names the order in force and applies a pick like a header click", async () => {
    const seen: Array<SortState | null> = [];
    await mount(
      <DataTable<Row>
        persistenceKey="probe"
        data={rows}
        columns={columns}
        sortMenu={sortMenu}
        onSortChange={(next) => seen.push(next)}
      />,
    );

    const button = screen.getByRole("button", { name: /Sort: As entered/ });
    fireEvent.click(button);
    const item = await waitFor(() =>
      screen.getByRole("menuitemradio", { name: "Z to A" }),
    );
    // The explanation sits at the foot of the menu.
    expect(
      screen.getByText("Titles are compared letter by letter."),
    ).toBeTruthy();
    fireEvent.click(item);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Sort: Z to A/ })).toBeTruthy(),
    );
    expect(titles()).toEqual(["Gamma", "Beta", "Alpha"]);
    expect(seen).toEqual([{ field: "title", direction: "desc" }]);
    expect(JSON.parse(window.localStorage.getItem("probe.sort")!)).toEqual({
      field: "title",
      direction: "desc",
    });
  });

  it("follows a header sort, and says Custom for an order it does not name", async () => {
    await mount(
      <DataTable<Row>
        data={rows}
        columns={columns}
        sortMenu={{ items: sortMenu.items.slice(0, 2) }}
      />,
    );

    // The header's first click sorts ascending: the menu's "A to Z".
    fireEvent.click(screen.getByRole("button", { name: /^Title/ }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Sort: A to Z/ })).toBeTruthy(),
    );
    // The second sorts descending, which this menu does not name.
    fireEvent.click(screen.getByRole("button", { name: /^Title/ }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Sort: Custom/ })).toBeTruthy(),
    );
  });

  it("draws no sort button without a menu", async () => {
    await mount(<DataTable<Row> data={rows} columns={columns} />);
    expect(screen.queryByRole("button", { name: /Sort:/ })).toBeNull();
  });
});
