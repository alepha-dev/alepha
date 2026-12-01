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
 * `denseHeader`: a 40 px header band, uppercase 11.5 px semibold labels and
 * a line under every row. Off by default.
 */
describe("DataTable (dense header)", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (ui: React.ReactNode) => {
    alepha = Alepha.create().with(AlephaReactRouter).with(AlephaReactI18n);
    await alepha.start();
    render(
      <AlephaContext.Provider value={alepha}>{ui}</AlephaContext.Provider>,
    );
    await waitFor(() => expect(screen.getByText("Alpha")).toBeTruthy());
  };

  it("sets the header band's height, type and the row lines", async () => {
    await mount(
      <DataTable<Row>
        data={[{ id: 1, title: "Alpha" }]}
        columns={columns}
        denseHeader
      />,
    );
    const table = document.querySelector("table")!;
    expect(table.getAttribute("data-dense-header")).toBe("true");
    for (const name of [
      "[&_th]:h-10",
      "[&_th]:uppercase",
      "[&_th]:text-[11.5px]",
      "[&_th]:font-semibold",
      "[&_tbody_tr]:border-b",
    ]) {
      expect(table.classList.contains(name)).toBe(true);
    }
  });

  it("gives a sortable column's button label the band's case", async () => {
    await mount(
      <DataTable<Row>
        data={[{ id: 1, title: "Alpha" }]}
        columns={{ title: { ...columns.title, sortable: true } }}
        denseHeader
      />,
    );
    const table = document.querySelector("table")!;
    expect(table.querySelector("th button")).toBeTruthy();
    for (const name of [
      "[&_th_button]:uppercase",
      "[&_th_button]:tracking-wide",
    ]) {
      expect(table.classList.contains(name)).toBe(true);
    }
  });

  it("keeps the default header without it", async () => {
    await mount(
      <DataTable<Row> data={[{ id: 1, title: "Alpha" }]} columns={columns} />,
    );
    const table = document.querySelector("table")!;
    expect(table.hasAttribute("data-dense-header")).toBe(false);
    expect(table.classList.contains("[&_th]:uppercase")).toBe(false);
  });
});
