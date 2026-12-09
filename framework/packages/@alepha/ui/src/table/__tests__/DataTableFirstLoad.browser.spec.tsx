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
 * Skeleton rows stand for "no answer yet", so they draw before the first
 * answer only. An empty list reloading (polling, a refresh) used to flicker
 * "No items", skeleton, "No items" on every request (#Q4813): it keeps
 * its empty state now while the reload is out.
 */
describe("DataTable (fetch mode, first load)", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const skeletons = (container: HTMLElement) =>
    container.querySelectorAll('[data-slot="skeleton"]').length;

  const mount = async (options: { pollMs?: number } = {}) => {
    alepha = Alepha.create().with(AlephaReactRouter).with(AlephaReactI18n);
    await alepha.start();
    // Each request waits for the case to answer it.
    const pending: Array<(rows: Row[]) => void> = [];
    let calls = 0;
    const fetch = () => {
      calls++;
      return new Promise<any>((resolve) => {
        pending.push((rows) =>
          resolve({
            content: rows,
            page: { number: 0, size: 20, totalElements: rows.length },
          }),
        );
      });
    };
    const ui = (signal: number) => (
      <AlephaContext.Provider value={alepha}>
        <DataTable<Row>
          columns={columns}
          fetch={fetch}
          pollMs={options.pollMs}
          refreshSignal={signal}
        />
      </AlephaContext.Provider>
    );
    const view = render(ui(0));
    return {
      ...view,
      calls: () => calls,
      answer: async (rows: Row[]) => {
        await waitFor(() => expect(pending.length).toBeGreaterThan(0));
        pending.shift()?.(rows);
      },
      refresh: (signal: number) => view.rerender(ui(signal)),
    };
  };

  it("draws skeleton rows, not the empty state, before the first answer", async () => {
    const { container, answer } = await mount();

    await waitFor(() => expect(skeletons(container)).toBeGreaterThan(0));
    expect(screen.queryByText("No items")).toBeNull();

    await answer([]);
    await waitFor(() => expect(screen.getByText("No items")).toBeTruthy());
    expect(skeletons(container)).toBe(0);
  });

  it("keeps the empty state through a refresh, never the skeleton", async () => {
    const { container, answer, refresh, calls } = await mount();
    await answer([]);
    await waitFor(() => expect(screen.getByText("No items")).toBeTruthy());

    refresh(1);

    // The reload is out and unanswered: the empty state stays.
    await waitFor(() => expect(calls()).toBe(2));
    expect(screen.getByText("No items")).toBeTruthy();
    expect(skeletons(container)).toBe(0);

    await answer([{ id: 1, title: "First" }]);
    await waitFor(() => expect(screen.getByText("First")).toBeTruthy());
  });

  it("keeps the empty state through polling, never the skeleton", async () => {
    const { container, answer, calls } = await mount({ pollMs: 20 });
    await answer([]);
    await waitFor(() => expect(screen.getByText("No items")).toBeTruthy());

    await waitFor(() => expect(calls()).toBeGreaterThan(1));
    expect(screen.getByText("No items")).toBeTruthy();
    expect(skeletons(container)).toBe(0);
  });
});
