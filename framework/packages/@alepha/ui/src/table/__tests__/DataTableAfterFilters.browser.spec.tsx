import { render, screen, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { DataTable } from "../DataTable.tsx";
import type { DataTableFilterFields } from "../dataTableTypes.ts";

interface Row {
  id: number;
  name: string;
}

const columns = {
  name: { label: "Name", cell: (r: Row) => r.name },
};

const rows: Row[] = [{ id: 1, name: "Camille" }];

const filterFields = {
  search: { preset: "search" },
} satisfies DataTableFilterFields;

/**
 * Whether `a` comes before `b` in document order.
 */
const precedes = (a: Element, b: Element) =>
  Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

/**
 * `afterFilters`: a switch between the list's views, drawn right after the
 * filters rather than at the far end of the row as `toolbar` is.
 */
describe("DataTable afterFilters", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
    window.localStorage.clear();
  });

  const mount = async (ui: ReactNode) => {
    alepha = Alepha.create().with(AlephaReactRouter).with(AlephaReactI18n);
    await alepha.start();
    render(
      <AlephaContext.Provider value={alepha}>{ui}</AlephaContext.Provider>,
    );
    await waitFor(() => expect(screen.getByText("Camille")).toBeTruthy());
  };

  it("sits on the row between the filters and the toolbar", async () => {
    await mount(
      <DataTable<Row, typeof filterFields>
        data={rows}
        columns={columns}
        filters={{ fields: filterFields }}
        afterFilters={<span>Upcoming</span>}
        toolbar={<span>Export</span>}
      />,
    );

    const view = screen.getByText("Upcoming");
    const form = screen.getByRole("textbox").closest("form");
    // Beside the form, not in it: what it holds is not a filter's field.
    expect(form?.contains(view)).toBe(false);
    expect(form?.nextElementSibling?.contains(view)).toBe(true);
    expect(precedes(view, screen.getByText("Export"))).toBe(true);
    // The form leaves the free room to the slot, which starts where it ends.
    expect(form?.classList.contains("flex-1")).toBe(false);
  });

  it("changes nothing on a table without it", async () => {
    await mount(
      <DataTable<Row, typeof filterFields>
        data={rows}
        columns={columns}
        filters={{ fields: filterFields }}
      />,
    );

    const form = screen.getByRole("textbox").closest("form");
    expect(form?.classList.contains("flex-1")).toBe(true);
    expect(form?.parentElement?.classList.contains("justify-end")).toBe(false);
    expect(
      document.querySelector('[data-slot="data-table-after-filters"]'),
    ).toBeNull();
  });

  it("draws a toolbar on its own", async () => {
    await mount(
      <DataTable<Row>
        data={rows}
        columns={columns}
        hideColumnPicker
        hideActionsMenu
        afterFilters={<span>Upcoming</span>}
      />,
    );

    expect(screen.getByText("Upcoming")).toBeTruthy();
  });

  it("stays on the row, before the filter dialog's button, on a phone", async () => {
    const matchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: true,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    });

    try {
      await mount(
        <DataTable<Row, typeof filterFields>
          data={rows}
          columns={columns}
          filters={{ fields: filterFields }}
          afterFilters={<span>Upcoming</span>}
        />,
      );

      const view = screen.getByText("Upcoming");
      const filters = await screen.findByRole("button", { name: "Filters" });
      expect(precedes(view, filters)).toBe(true);
    } finally {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: matchMedia,
      });
    }
  });
});
