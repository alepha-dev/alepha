import { act, render, screen, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { DataTable } from "../DataTable.tsx";

interface Row {
  id: number;
  title: string;
  owner: string;
  updated: string;
}

const rows: Row[] = [
  { id: 1, title: "Alpha", owner: "Ann", updated: "Monday" },
];

const columns = {
  title: { label: "Title", priority: 1, cell: (r: Row) => r.title },
  owner: { label: "Owner", priority: 2, cell: (r: Row) => r.owner },
  updated: { label: "Updated", priority: 3, cell: (r: Row) => r.updated },
};

/**
 * Column priorities: under a width of the table's own container, the
 * columns of the lowest priorities hide, and the column picker's state is
 * left alone.
 */
describe("DataTable (column priorities)", () => {
  let alepha: Alepha | undefined;
  const observers: Array<{
    callback: ResizeObserverCallback;
    target?: Element;
  }> = [];
  const original = globalThis.ResizeObserver;

  beforeAll(() => {
    setupJsdomMocks();
    globalThis.ResizeObserver = class {
      readonly entry: { callback: ResizeObserverCallback; target?: Element };
      constructor(callback: ResizeObserverCallback) {
        this.entry = { callback };
        observers.push(this.entry);
      }
      observe(target: Element) {
        this.entry.target = target;
      }
      unobserve() {}
      disconnect() {
        observers.splice(observers.indexOf(this.entry), 1);
      }
    } as unknown as typeof ResizeObserver;
  });

  afterAll(() => {
    globalThis.ResizeObserver = original;
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
    observers.length = 0;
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

  /**
   * Reports a new width for the table's container, as the browser would.
   */
  const resize = (width: number) =>
    act(() => {
      for (const observer of observers) {
        observer.callback(
          [
            {
              target: observer.target!,
              contentRect: { width } as DOMRectReadOnly,
            } as ResizeObserverEntry,
          ],
          {} as ResizeObserver,
        );
      }
    });

  const headers = () =>
    Array.from(document.querySelectorAll("thead th[data-column]")).map((th) =>
      th.getAttribute("data-column"),
    );

  it("hides the lowest priorities as the table narrows, and brings them back", async () => {
    await mount(
      <DataTable<Row> persistenceKey="probe" data={rows} columns={columns} />,
    );
    // Unmeasured, every column shows.
    expect(headers()).toEqual(["title", "owner", "updated"]);

    // Priority 3 needs 640 px, priority 2 needs 480 px.
    resize(600);
    expect(headers()).toEqual(["title", "owner"]);
    expect(screen.queryByText("Monday")).toBeNull();

    resize(400);
    expect(headers()).toEqual(["title"]);

    resize(1200);
    expect(headers()).toEqual(["title", "owner", "updated"]);
    // The reader's column choice was never touched.
    expect(window.localStorage.getItem("probe.columns")).toBeNull();
  });

  it("reads the widths the table gives", async () => {
    await mount(
      <DataTable<Row>
        data={rows}
        columns={columns}
        priorityWidths={{ 3: 400 }}
      />,
    );
    resize(500);
    // Priority 2 has no width here, so it never hides.
    expect(headers()).toEqual(["title", "owner", "updated"]);
    resize(300);
    expect(headers()).toEqual(["title", "owner"]);
  });

  it("measures nothing when no column has a priority", async () => {
    await mount(
      <DataTable<Row>
        data={rows}
        columns={{ title: { label: "Title", cell: (r: Row) => r.title } }}
      />,
    );
    expect(observers).toHaveLength(0);
  });
});
