import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { $page, ReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { act } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { DataTable } from "../DataTable.tsx";
import type { DataTableFilterFields } from "../dataTableTypes.ts";

interface Row {
  id: number;
  title: string;
}

const columns = {
  title: { label: "Title", cell: (r: Row) => r.title },
};

const pageOf = (rows: Row[]) => ({
  content: rows,
  page: {
    number: 0,
    size: 20,
    offset: 0,
    numberOfElements: rows.length,
    totalElements: rows.length,
    totalPages: 1,
    isEmpty: rows.length === 0,
    isFirst: true,
    isLast: true,
  },
});

const filterFields = {
  search: { preset: "search" },
  stale: { schema: z.boolean(), label: "Stale" },
} satisfies DataTableFilterFields;

class App {
  list = $page({
    path: "/list",
    component: () => <div>list</div>,
  });
}

/**
 * A boolean filter (#Q4774). `Control` draws a boolean as a Yes / No select,
 * so the Filter menu offers it as a list, not as a text box it no longer is.
 */
describe("DataTable (a boolean on the filter bar)", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
    window.localStorage.clear();
    window.history.replaceState({}, "", "/");
  });

  const mount = async () => {
    alepha = Alepha.create().with(AlephaReact).with(AlephaReactI18n).with(App);
    await alepha.start();
    const router = alepha.inject(ReactRouter);
    await act(async () => {
      await router.push("/list");
    });
    const seen: Array<Record<string, any> | undefined> = [];
    render(
      <AlephaContext.Provider value={alepha}>
        <DataTable<Row, typeof filterFields>
          columns={columns}
          filters={{ fields: filterFields }}
          fetch={async ({ filters }) => {
            seen.push(filters);
            return pageOf([{ id: 1, title: "Alpha" }]);
          }}
        />
      </AlephaContext.Provider>,
    );
    await waitFor(() => expect(screen.getByText("Alpha")).toBeTruthy());
    return { seen };
  };

  const addStale = async () => {
    fireEvent.keyDown(screen.getByRole("button", { name: "Filter" }), {
      key: "ArrowDown",
    });
    const menu = await screen.findByRole("menu");
    return within(menu).getByRole("menuitem", { name: /^Stale/ });
  };

  it("is offered as a list in the Filter menu", async () => {
    await mount();
    expect((await addStale()).textContent).toBe("Stalelist");
  });

  it("filters on true once Yes is picked", async () => {
    const { seen } = await mount();
    fireEvent.click(await addStale());

    const slot = await waitFor(() => {
      const found = document.querySelector('[data-filter="stale"]');
      expect(found).toBeTruthy();
      return found as HTMLElement;
    });
    const combobox = within(slot).getByRole("combobox");
    fireEvent.keyDown(combobox, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "Yes" }));

    await waitFor(() => expect(seen.at(-1)?.stale).toBe(true));
  });
});
