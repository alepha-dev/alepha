import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks, expectAccessible } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { DataTable } from "../DataTable.tsx";
import type {
  DataTableFilterFields,
  DataTableFilterValues,
} from "../dataTableTypes.ts";

interface Row {
  id: number;
  title: string;
}

const columns = {
  title: { label: "Title", cell: (r: Row) => r.title },
};

const filterFields = {
  search: { preset: "search" },
  status: {
    schema: z.enum(["open", "closed"]),
    label: "Status",
    operators: "is",
    items: [
      { value: "open", label: "Open" },
      { value: "closed", label: "Closed" },
    ],
  },
  owner: { schema: z.string(), label: "Owner" },
  priority: { schema: z.number(), label: "Priority" },
} satisfies DataTableFilterFields;

type Filters = DataTableFilterValues<typeof filterFields>;

/**
 * The table's filter bar: the behaviours that are state rather than markup,
 * and so the ones a refactor can break without a type error.
 *
 * - A filter on the bar is narrowing the list: one holding a value is there
 *   however it got it, and one holding none is not (#Q6232).
 * - The exception is the filter being set: it is there while its list is open
 *   or its box has the focus, and leaves if that ends with nothing chosen.
 * - An operator goes back to its default when its value empties by any
 *   route, not only the button - or it keeps counting as a filter while
 *   narrowing nothing.
 */
describe("DataTableFilterBar", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
    window.localStorage.clear();
  });

  /**
   * Mounts a table whose bar has the search box, a Status list (with is / is
   * not) and an Owner text filter, both optional, seeded with `seed`. Returns
   * the last filters the table fetched with, so a spec can read what the form
   * holds after an interaction.
   */
  const mount = async (seed?: Filters) => {
    alepha = Alepha.create().with(AlephaReactRouter).with(AlephaReactI18n);
    await alepha.start();
    const seen: Array<Filters | undefined> = [];
    render(
      <AlephaContext.Provider value={alepha}>
        <DataTable<Row, typeof filterFields>
          columns={columns}
          filters={{ fields: filterFields, seedValues: seed }}
          fetch={async ({ filters }) => {
            seen.push({ ...filters });
            return {
              content: [{ id: 1, title: "Alpha" }],
              page: {
                number: 0,
                size: 20,
                offset: 0,
                numberOfElements: 1,
                totalElements: 1,
                totalPages: 1,
                isEmpty: false,
                isFirst: true,
                isLast: true,
              },
            };
          }}
        />
      </AlephaContext.Provider>,
    );
    await waitFor(() => expect(screen.getByText("Alpha")).toBeTruthy());
    return { last: () => seen.at(-1) };
  };

  const slot = (key: string) =>
    document.querySelector(`[data-filter="${key}"]`);

  const filterButton = () => screen.getByRole("button", { name: "Filter" });

  const add = async (label: string) => {
    fireEvent.keyDown(filterButton(), { key: "ArrowDown" });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: new RegExp(`^${label}`) }),
    );
  };

  it("starts with the search box alone", async () => {
    await mount();

    expect(screen.getByPlaceholderText("Search")).toBeTruthy();
    expect(slot("status")).toBeNull();
    expect(slot("owner")).toBeNull();
  });

  it("shows a filter that already holds a value, and names it on the trigger", async () => {
    await mount({ status: "closed", statusOp: "not" });

    await waitFor(() => expect(slot("status")).toBeTruthy());
    const trigger = slot("status")!.querySelector(
      '[data-slot="combobox-trigger"]',
    );
    // One text run, one space between each word: "Status: not Closed".
    expect(trigger?.textContent).toBe("Status: not Closed");
    // axe: the table with its filter bar holding a filter (#Q3338).
    await expectAccessible();
    expect(slot("owner")).toBeNull();
  });

  /**
   * A middle click as the browser sends it: the press, the release, then
   * `auxclick`. Answers whether the press was left to the browser.
   */
  const middleClick = (target: Element) => {
    const init = { bubbles: true, cancelable: true, button: 1 };
    const left = fireEvent(target, new MouseEvent("mousedown", init));
    fireEvent(target, new MouseEvent("mouseup", init));
    fireEvent(target, new MouseEvent("auxclick", init));
    return left;
  };

  it("clears a set filter on a middle click, and opens no list (#Q5935)", async () => {
    const { last } = await mount({ status: "closed" });
    await waitFor(() => expect(slot("status")).toBeTruthy());

    // Cancelled, so no autoscroll, and no list opened.
    expect(
      middleClick(
        slot("status")!.querySelector('[data-slot="combobox-trigger"]')!,
      ),
    ).toBe(false);

    await waitFor(() => expect(last()?.status).toBeUndefined());
    expect(slot("status")).toBeNull();
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("clears a text filter on a middle click (#Q5935)", async () => {
    const { last } = await mount({ owner: "ada" });
    await waitFor(() => expect(slot("owner")).toBeTruthy());

    expect(middleClick(slot("owner")!.querySelector("input")!)).toBe(false);

    await waitFor(() => expect(last()?.owner).toBeUndefined());
    expect(slot("owner")).toBeNull();
  });

  it("leaves the middle click to the browser on a filter that may not leave (#Q5935)", async () => {
    const { last } = await mount({ search: "alpha" });
    const search = screen.getByPlaceholderText("Search");

    expect(middleClick(search)).toBe(true);

    expect((search as HTMLInputElement).value).toBe("alpha");
    expect(last()?.search).toBe("alpha");
  });

  it("takes back the room the trigger keeps for the clear cross it hides", async () => {
    await mount({ status: "closed" });

    await waitFor(() => expect(slot("status")).toBeTruthy());
    // jsdom loads no Tailwind, so the rule is read off the classes: the label
    // run still carries its `me-*` for the in-field cross, and the box, which
    // hides that cross, carries the rule that zeroes it.
    const label = slot("status")!.querySelector(
      '[data-slot="combobox-trigger"] [data-slot="trigger-label"]',
    ) as HTMLElement | null;
    expect(label?.className).toMatch(/\bme-(\d|\[)/);
    const box = slot("status")!.firstElementChild as HTMLElement;
    expect(box.className).toContain('[&_[data-slot="trigger-label"]]:me-0');
  });

  it("shows a filter holding only an operator, and keeps the operator", async () => {
    const { last } = await mount({ statusOp: "not" });

    await waitFor(() => expect(slot("status")).toBeTruthy());
    // Restored on mount is not "emptied": nothing held a value before.
    expect(last()?.statusOp).toBe("not");
  });

  it("clears a set filter in one press, and gives the focus to the Filter menu", async () => {
    const { last } = await mount({ status: "open", statusOp: "not" });
    await waitFor(() => expect(slot("status")).toBeTruthy());

    const clear = screen.getByRole("button", { name: "Clear value: Status" });
    clear.focus();
    fireEvent.click(clear);

    await waitFor(() => expect(last()?.status).toBeUndefined());
    expect(last()?.statusOp).toBeUndefined();
    expect(slot("status")).toBeNull();
    // Left on a button that is gone, the focus would fall to the page.
    expect(document.activeElement).toBe(filterButton());
  });

  it("drops an added list filter whose list closes with nothing chosen", async () => {
    await mount();

    await add("Status");
    await screen.findByRole("option", { name: "Open" });
    expect(slot("status")).toBeTruthy();
    // Named, not "None": nothing is chosen yet, and the bar has no label.
    expect(
      slot("status")!.querySelector('[data-slot="combobox-trigger"]')
        ?.textContent,
    ).toBe("Status");
    expect(
      screen.queryByRole("button", { name: "Clear value: Status" }),
    ).toBeNull();

    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });

    await waitFor(() => expect(slot("status")).toBeNull());
  });

  it("keeps an added list filter once a value is picked", async () => {
    const { last } = await mount();

    await add("Status");
    fireEvent.click(await screen.findByRole("option", { name: "Closed" }));

    await waitFor(() => expect(last()?.status).toBe("closed"));
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(slot("status")).toBeTruthy();
  });

  it("drops an operator picked with no value under it", async () => {
    const { last } = await mount();

    await add("Status");
    await screen.findByRole("option", { name: "Open" });
    fireEvent.click(screen.getByText("is not"));
    await waitFor(() => expect(last()?.statusOp).toBe("not"));

    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });

    await waitFor(() => expect(slot("status")).toBeNull());
    await waitFor(() => expect(last()?.statusOp).toBeUndefined());
  });

  it("keeps a text filter while it has the focus, and drops it empty after", async () => {
    await mount();

    await add("Owner");
    await waitFor(() => expect(slot("owner")).toBeTruthy());
    const box = slot("owner")!.querySelector("input")!;
    await waitFor(() => expect(document.activeElement).toBe(box));

    // Typed and wiped: still being set.
    fireEvent.change(box, { target: { value: "ada" } });
    fireEvent.change(box, { target: { value: "" } });
    expect(slot("owner")).toBeTruthy();

    act(() => box.blur());
    await waitFor(() => expect(slot("owner")).toBeNull());
    // The Filter button does not take the focus: a browser blurs the box
    // before the field the reader clicked has it, and would lose it here.
    expect(document.activeElement).toBe(document.body);
  });

  it("keeps an empty text filter when the window loses the focus", async () => {
    await mount();

    await add("Owner");
    await waitFor(() => expect(slot("owner")).toBeTruthy());
    const box = slot("owner")!.querySelector("input")!;
    await waitFor(() => expect(document.activeElement).toBe(box));

    // What a browser sends then: a blur, the box still the active element.
    fireEvent.blur(box);

    expect(slot("owner")).toBeTruthy();
  });

  it("resets the operator when the value empties without the button", async () => {
    const { last } = await mount({ status: "open", statusOp: "not" });
    await waitFor(() => expect(slot("status")).toBeTruthy());

    // A route that empties the value and tells nothing else: the select's own
    // cross, which the bar's box hides in a browser but which is still in the
    // markup, and still what a keyboard or an unticked option amounts to.
    const ownClear = slot("status")!.querySelector<HTMLElement>(
      '[data-slot="combobox-clear"], [data-slot="control-clear"]',
    );
    expect(ownClear).toBeTruthy();
    fireEvent.click(ownClear!);

    await waitFor(() => expect(last()?.statusOp).toBeUndefined());
    expect(last()?.status).toBeUndefined();
    expect(slot("status")).toBeNull();
  });

  it("shows a filter holding a falsy value, and offers to clear it", async () => {
    // `0` narrows the fetch like any other number: the bar must say so.
    const { last } = await mount({ priority: 0 });

    await waitFor(() => expect(slot("priority")).toBeTruthy());
    expect(last()?.priority).toBe(0);
    expect(
      screen.getByRole("button", { name: "Clear value: Priority" }),
    ).toBeTruthy();
  });
});
