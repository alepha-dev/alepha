import { readFileSync } from "node:fs";
import { join } from "node:path";

import { render, screen, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { Card } from "../../core/Card.tsx";
import { DataTable } from "../DataTable.tsx";

interface Row {
  id: number;
  title: string;
}

const columns = {
  title: { label: "Title", cell: (r: Row) => r.title },
};

const rows: Row[] = [{ id: 1, title: "Alpha" }];

/**
 * In dark, the rows of a table that fills the page take the page's fill
 * (#Q6629), by a rule of `styles.css`. jsdom loads no stylesheet, so the
 * rule's own selector is read from the file and asked which tables it reaches.
 */
describe("DataTable (page fill in dark)", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    document.documentElement.classList.remove("dark");
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (ui: React.ReactNode) => {
    alepha = Alepha.create().with(AlephaReactRouter).with(AlephaReactI18n);
    await alepha.start();
    const view = render(
      <AlephaContext.Provider value={alepha}>{ui}</AlephaContext.Provider>,
    );
    await waitFor(() => expect(screen.getByText("Alpha")).toBeTruthy());
    return view;
  };

  const selector = (): string => {
    const css = readFileSync(
      join(import.meta.dirname, "../../styles.css"),
      "utf8",
    );
    const rule = /\n(\.dark\s+\[data-slot="data-table"\][^{]*)\{([^}]*)\}/.exec(
      css,
    );
    expect(rule?.[2]).toContain("background-color: var(--background)");
    return rule![1]!.trim();
  };

  const reached = () => document.querySelectorAll(selector()).length;

  it("reaches a table that fills the page, in dark only", async () => {
    await mount(
      <DataTable<Row>
        className="min-h-0 flex-1"
        data={rows}
        columns={columns}
      />,
    );
    expect(reached()).toBe(0);
    document.documentElement.classList.add("dark");
    expect(reached()).toBe(1);
  });

  it("reaches it beside a presets rail too", async () => {
    document.documentElement.classList.add("dark");
    const { container } = await mount(
      <DataTable<Row>
        className="min-h-0 flex-1"
        data={rows}
        columns={columns}
        filters={{
          fields: {},
          presets: { items: [{ key: "a", label: "Preset A", values: {} }] },
        }}
      />,
    );
    expect(container.querySelectorAll('[data-slot="data-table"]')).toHaveLength(
      1,
    );
    expect(reached()).toBe(1);
  });

  it("leaves a table of its content's height alone, rail or not", async () => {
    document.documentElement.classList.add("dark");
    await mount(
      <DataTable<Row>
        data={rows}
        columns={columns}
        filters={{
          fields: {},
          presets: { items: [{ key: "a", label: "Preset A", values: {} }] },
        }}
      />,
    );
    expect(reached()).toBe(0);
  });

  it("leaves a table that fills a card or a dialog alone", async () => {
    document.documentElement.classList.add("dark");
    const table = (
      <DataTable<Row>
        className="min-h-0 flex-1"
        data={rows}
        columns={columns}
      />
    );
    const card = await mount(<Card>{table}</Card>);
    expect(reached()).toBe(0);
    card.unmount();
    await alepha?.stop();

    await mount(<div role="dialog">{table}</div>);
    expect(reached()).toBe(0);
  });
});
