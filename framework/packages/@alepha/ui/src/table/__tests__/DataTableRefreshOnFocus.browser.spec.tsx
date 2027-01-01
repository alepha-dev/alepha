import { act, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime, DateTimeProvider } from "alepha/datetime";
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
 * `refreshOnFocus` (#Q4069): a background reload when the tab becomes
 * visible again, unless the rows were read a moment ago.
 */
describe("DataTable refreshOnFocus", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const setHidden = async (hidden: boolean) => {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => hidden,
    });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
  };

  /**
   * The table with its first answer on screen. `act` returns once the rows
   * and their effects are in: the age of the rows is counted from there, and
   * an answer that landed after the clock travelled would read as fresh, so
   * the table would rightly never reload.
   */
  const mount = async (
    refreshOnFocus: boolean,
    cols: typeof columns | Record<string, any> = columns,
  ) => {
    alepha = Alepha.create()
      .with(AlephaDateTime)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    await alepha.start();
    const clock = alepha.inject(DateTimeProvider);
    clock.pause();
    let calls = 0;
    await act(async () => {
      render(
        <AlephaContext.Provider value={alepha}>
          <DataTable<Row>
            columns={cols}
            refreshOnFocus={refreshOnFocus}
            fetch={async () => {
              calls++;
              return {
                content: [{ id: 1, title: `Load ${calls}` }],
                page: { number: 0, size: 20, totalElements: 1 },
              } as any;
            }}
          />
        </AlephaContext.Provider>,
      );
    });
    expect(calls).toBe(1);
    return { clock, calls: () => calls };
  };

  it("reloads once when the tab comes back after a while, keeping the rows on screen", async () => {
    const { clock, calls } = await mount(true);
    expect(screen.getByText("Load 1")).toBeTruthy();

    await setHidden(true);
    await clock.travel(60_000);
    await setHidden(false);

    expect(screen.getByText("Load 2")).toBeTruthy();
    expect(calls()).toBe(2);
  });

  it("sends nothing when the rows were read a moment ago", async () => {
    const { calls } = await mount(true);

    await setHidden(true);
    await setHidden(false);

    expect(calls()).toBe(1);
  });

  it("is off by default", async () => {
    const { clock, calls } = await mount(false);

    await setHidden(true);
    await clock.travel(60_000);
    await setHidden(false);

    expect(calls()).toBe(1);
  });

  it("never reloads under an edit: a field inside the table has focus", async () => {
    const { clock, calls } = await mount(true, {
      title: {
        label: "Title",
        cell: (r: Row) => (
          <input aria-label="Edit title" defaultValue={r.title} />
        ),
      },
    });
    (screen.getByLabelText("Edit title") as HTMLInputElement).focus();

    await setHidden(true);
    await clock.travel(60_000);
    await setHidden(false);

    expect(calls()).toBe(1);
  });
});
