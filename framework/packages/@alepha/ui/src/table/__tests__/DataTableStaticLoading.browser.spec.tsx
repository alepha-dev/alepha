import { render, screen, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import {
  AlephaContext,
  AlephaReact,
  type UseQueryReturn,
  useQuery,
} from "alepha/react";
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

/**
 * `query` (#Q4810): a static table fed from `useQuery` reads its first load
 * from the query, so a caller cannot forget `loading` and flash the empty
 * state before the rows; a refresh keeps the rows on screen.
 */
describe("DataTable (static mode, query)", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async () => {
    alepha = Alepha.create()
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    await alepha.start();
    // Each read waits for the case to answer it.
    const pending: Array<(rows: Row[]) => void> = [];
    const handler = () =>
      new Promise<Row[]>((resolve) => {
        pending.push(resolve);
      });
    let query: UseQueryReturn<Row[]> | undefined;
    const Page = () => {
      const rows = useQuery<Row[]>({ handler }, []);
      query = rows;
      return (
        <DataTable<Row> data={rows.data ?? []} query={rows} columns={columns} />
      );
    };
    const view = render(
      <AlephaContext.Provider value={alepha}>
        <Page />
      </AlephaContext.Provider>,
    );
    return {
      ...view,
      answer: async (rows: Row[]) => {
        await waitFor(() => expect(pending.length).toBeGreaterThan(0));
        pending.shift()?.(rows);
      },
      refetch: () => void query?.refetch(),
    };
  };

  const skeletons = (container: HTMLElement) =>
    container.querySelectorAll('[data-slot="skeleton"]').length;

  it("draws skeleton rows, never the empty state, until the query's first answer", async () => {
    const { container, answer } = await mount();

    await waitFor(() => expect(skeletons(container)).toBeGreaterThan(0));
    expect(screen.queryByText("No items")).toBeNull();

    await answer([{ id: 1, title: "First" }]);
    await waitFor(() => expect(screen.getByText("First")).toBeTruthy());
    expect(skeletons(container)).toBe(0);
  });

  it("shows the empty state once the query answers nothing", async () => {
    const { answer } = await mount();

    await answer([]);

    await waitFor(() => expect(screen.getByText("No items")).toBeTruthy());
  });

  it("keeps the rows through a refresh rather than drawing the skeleton again", async () => {
    const { container, answer, refetch } = await mount();
    await answer([{ id: 1, title: "First" }]);
    await waitFor(() => expect(screen.getByText("First")).toBeTruthy());

    refetch();

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText("First")).toBeTruthy();
    expect(skeletons(container)).toBe(0);
  });
});
