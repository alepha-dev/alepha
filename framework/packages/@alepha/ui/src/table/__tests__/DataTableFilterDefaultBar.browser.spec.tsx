import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { CircleDot } from "lucide-react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { filterSlotWidth } from "../../core/filterSlotWidth.ts";
import { DataTable } from "../DataTable.tsx";
import type {
  DataTableFilterFields,
  DataTablePersistedFacets,
} from "../dataTableTypes.ts";

interface Row {
  id: number;
  title: string;
}

const columns = {
  title: { label: "Title", cell: (r: Row) => r.title },
};

const rows: Row[] = [{ id: 1, title: "Alpha" }];

// Labels no select could derive from the values, so an option reading one
// proves `optionLabel` was asked.
const STATUS_LABELS = { open: "In progress", closed: "Finished" } as const;

/**
 * One field of each mode, and the shapes a bar has to classify: a search
 * preset (locked), an enum with its labels from `optionLabel` (default, which
 * behaves as optional), an enum with `items` (optional), and a plain text field (optional).
 */
const filterFields = {
  search: { preset: "search" },
  status: {
    schema: z.enum(["open", "closed"]),
    label: "Status",
    icon: CircleDot,
    mode: "default",
    operators: "is",
    optionLabel: (value: keyof typeof STATUS_LABELS) => STATUS_LABELS[value],
  },
  team: {
    schema: z.array(z.string()),
    label: "Team",
    items: ["Platform", "Design"],
  },
  owner: { schema: z.string(), label: "Owner" },
} satisfies DataTableFilterFields;

/**
 * The bar `DataTable` draws from `filters.fields` when there is no
 * `render` (#E58, #Q2314).
 *
 * What is under test is state rather than markup, so a refactor can break it
 * with every type still green: which filters a reader starts with, what their
 * menu offers, and what Clear filters takes the bar back to.
 */
describe("DataTable (the filter bar drawn from fields)", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
    window.localStorage.clear();
  });

  const start = async () => {
    alepha = Alepha.create().with(AlephaReactRouter).with(AlephaReactI18n);
    await alepha.start();
    return alepha;
  };

  const mount = async (
    options: {
      fields?: DataTableFilterFields;
      persistenceKey?: string;
      persist?: DataTablePersistedFacets;
      seedValues?: Record<string, unknown>;
    } = {},
  ) => {
    const app = alepha ?? (await start());
    const view = render(
      <AlephaContext.Provider value={app}>
        <DataTable<Row, DataTableFilterFields>
          data={rows}
          columns={columns}
          persistenceKey={options.persistenceKey}
          persist={options.persist}
          filters={{
            fields: options.fields ?? filterFields,
            seedValues: options.seedValues,
          }}
        />
      </AlephaContext.Provider>,
    );
    await waitFor(() => expect(screen.getByText("Alpha")).toBeTruthy());
    return view;
  };

  const slot = (key: string) =>
    document.querySelector(`[data-filter="${key}"]`);

  const keysOnBar = () =>
    [...document.querySelectorAll("[data-filter]")].map((el) =>
      el.getAttribute("data-filter"),
    );

  const openAddMenu = async () => {
    const trigger = screen.getByRole("button", { name: "Filter" });
    // Base UI opens a menu from its trigger on a key as well as a press; the
    // key path is the one jsdom drives reliably.
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    return screen.findByRole("menu");
  };

  const addFilter = async (label: string) => {
    const menu = await openAddMenu();
    fireEvent.click(
      within(menu).getByRole("menuitem", { name: new RegExp(`^${label}`) }),
    );
  };

  describe("modes", () => {
    it("starts with the locked filters, and none that holds nothing", async () => {
      await mount();

      expect(slot("search")).toBeTruthy();
      // `mode: "default"` no longer puts an empty filter on the bar (#Q6232).
      expect(slot("status")).toBeNull();
      expect(slot("team")).toBeNull();
      expect(slot("owner")).toBeNull();
    });

    it("draws the search preset with the kit's placeholder, and no way to remove it", async () => {
      await mount();

      expect(screen.getByPlaceholderText("Search")).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: /Clear value: Search/ }),
      ).toBeNull();
      const menu = await openAddMenu();
      expect(
        within(menu).queryByRole("menuitem", { name: /^Search/ }),
      ).toBeNull();
    });

    it("lets a property written beside the preset win", async () => {
      await mount({
        fields: {
          search: { preset: "search", placeholder: "Search a tag" },
        },
      });

      expect(screen.getByPlaceholderText("Search a tag")).toBeTruthy();
    });

    it("sizes a text filter's slot to its placeholder, and never from the font (#Q2408, #Q6192)", async () => {
      const placeholder = "Search a client, a court or an email";
      await mount({
        fields: { search: { preset: "search", placeholder } },
      });

      const input = screen.getByPlaceholderText(
        placeholder,
      ) as HTMLInputElement;
      // An input's content width follows the font: it must weigh nothing.
      expect(input.size).toBe(1);
      const slot = input.closest("[data-filter]")!.parentElement!;
      expect(slot.style.minWidth).toBe(
        `min(100%, max(13.2rem, ${filterSlotWidth(placeholder)}rem))`,
      );
    });

    it("keeps the slot's floor for a short placeholder", async () => {
      await mount();

      expect(filterSlotWidth("Search")).toBeLessThan(13.2);
      const input = screen.getByPlaceholderText("Search") as HTMLInputElement;
      const slot = input.closest("[data-filter]")!.parentElement!;
      expect(slot.style.minWidth).toContain("max(13.2rem");
    });

    it("offers every filter off the bar in the menu, each with its kind, then Clear filters", async () => {
      await mount();

      const menu = await openAddMenu();
      const items = within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent);
      // An array with items is a list, a plain string is text.
      expect(items).toEqual([
        "Statuslist",
        "Teamlist",
        "Ownertext",
        "Clear filters",
      ]);
    });

    it("puts an added filter on the bar, after the locked one", async () => {
      await mount();

      await addFilter("Owner");

      await waitFor(() => expect(keysOnBar()).toEqual(["search", "owner"]));
    });

    it("offers no filter that is already on the bar", async () => {
      await mount({ seedValues: { owner: "ada" } });

      const menu = await openAddMenu();
      expect(
        within(menu).queryByRole("menuitem", { name: /^Owner/ }),
      ).toBeNull();
      expect(
        within(menu).getByRole("menuitem", { name: /^Team/ }),
      ).toBeTruthy();
    });

    it("draws filters in the order they were set, not declared", async () => {
      // Declared team then owner; owner set first, then team.
      await mount({ seedValues: { owner: "ada" } });

      await addFilter("Team");
      fireEvent.click(await screen.findByRole("option", { name: "Design" }));

      await waitFor(() =>
        expect(keysOnBar()).toEqual(["search", "owner", "team"]),
      );
    });
  });

  describe("the controls", () => {
    it("takes the options of an enum from its schema, labelled by optionLabel", async () => {
      await mount();

      await addFilter("Status");

      expect(
        await screen.findByRole("option", { name: "In progress" }),
      ).toBeTruthy();
      expect(screen.getByRole("option", { name: "Finished" })).toBeTruthy();
    });

    it("names each control from its label", async () => {
      await mount({ seedValues: { status: "open", owner: "ada" } });

      expect(screen.getByRole("combobox", { name: "Status" })).toBeTruthy();
      expect(screen.getByRole("textbox", { name: "Owner" })).toBeTruthy();
    });
  });

  describe("hidden", () => {
    it("keeps an empty hidden filter off the bar and out of the menu", async () => {
      await mount({
        fields: {
          ...filterFields,
          status: { ...filterFields.status, hidden: true },
          team: { ...filterFields.team, hidden: true },
        },
      });

      expect(slot("status")).toBeNull();
      const menu = await openAddMenu();
      expect(
        within(menu).queryByRole("menuitem", { name: /^Team/ }),
      ).toBeNull();
    });

    it("still draws a hidden filter that narrows the list", async () => {
      await mount({
        fields: {
          ...filterFields,
          team: { ...filterFields.team, hidden: true },
        },
        seedValues: { team: ["Design"] },
      });

      await waitFor(() => expect(slot("team")).toBeTruthy());
    });
  });

  describe("remembered", () => {
    it("brings back the filters that held a value, and no other", async () => {
      // `filterVisibility` is what earlier releases stored: the filters the
      // reader had put on the bar, empty or not. It counts for nothing now.
      window.localStorage.setItem(
        "probe.filterVisibility",
        JSON.stringify({ added: ["team"], removed: [] }),
      );
      window.localStorage.setItem(
        "probe.filters",
        JSON.stringify({ owner: "ada" }),
      );

      await mount({ persistenceKey: "probe" });

      expect(keysOnBar()).toEqual(["search", "owner"]);
    });
  });

  describe("reset", () => {
    const resetItem = async () =>
      within(await openAddMenu()).getByRole("menuitem", {
        name: "Clear filters",
      });

    it("is offered in the Filter menu, and disabled while nothing is set", async () => {
      await mount();

      expect((await resetItem()).hasAttribute("data-disabled")).toBe(true);
      // One funnel: the toolbar's own menu would hold the same item.
      expect(screen.queryByRole("button", { name: "Filters" })).toBeNull();
    });

    it("empties the values, and the bar with them", async () => {
      await mount({ seedValues: { search: "al", owner: "ada" } });
      await waitFor(() => expect(slot("owner")).toBeTruthy());

      fireEvent.click(await resetItem());

      await waitFor(() => expect(keysOnBar()).toEqual(["search"]));
      expect(
        (screen.getByPlaceholderText("Search") as HTMLInputElement).value,
      ).toBe("");
    });

    it("keeps a menu of its own for a bar with nothing to add", async () => {
      await mount({ fields: { search: { preset: "search" } } });

      expect(screen.queryByRole("button", { name: "Filter" })).toBeNull();
      expect(screen.getByRole("button", { name: "Filters" })).toBeTruthy();
    });

    it("keeps the Filter menu when every filter is in use", async () => {
      await mount({
        fields: { search: { preset: "search" }, owner: filterFields.owner },
        seedValues: { owner: "ada" },
      });

      expect((await resetItem()).hasAttribute("data-disabled")).toBe(false);
      expect(screen.getAllByRole("menuitem")).toHaveLength(1);
    });
  });

  describe("render", () => {
    it("draws no bar when the caller renders the filters", async () => {
      const app = await start();
      let rendered = false;
      render(
        <AlephaContext.Provider value={app}>
          <DataTable<Row, typeof filterFields>
            data={rows}
            columns={columns}
            filters={{
              fields: filterFields,
              render: (form) => {
                rendered = form.input.status !== undefined;
                return <span>custom filters</span>;
              },
            }}
          />
        </AlephaContext.Provider>,
      );
      await waitFor(() => expect(screen.getByText("Alpha")).toBeTruthy());

      expect(rendered).toBe(true);
      expect(screen.getByText("custom filters")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Filter" })).toBeNull();
      expect(slot("status")).toBeNull();
    });
  });

  describe("on a phone", () => {
    const matchMedia = window.matchMedia;

    afterEach(() => {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: matchMedia,
      });
    });

    it("lists every filter in the dialog, each like a locked one", async () => {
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

      await mount();
      await act(async () => {
        fireEvent.click(await screen.findByRole("button", { name: "Filters" }));
      });

      const dialog = await screen.findByRole("dialog");
      const keys = [...dialog.querySelectorAll("[data-filter]")].map((el) =>
        el.getAttribute("data-filter"),
      );
      expect(keys).toEqual(["search", "status", "team", "owner"]);
      // The dialog stretches its form's children and grandchildren
      // (`[&>*]`, `[&>*>*]`), and jsdom lays nothing out, so the nesting that
      // selector reaches is what is pinned: form > the bar's `contents`
      // wrapper > the slot > the filter.
      const form = dialog.querySelector("form");
      for (const filter of dialog.querySelectorAll("[data-filter]")) {
        expect(filter.parentElement?.parentElement?.parentElement).toBe(form);
      }
      expect(
        within(dialog).queryByRole("button", {
          name: /Clear value: (Status|Team|Owner)/,
        }),
      ).toBeNull();
      expect(
        within(dialog).queryByRole("button", { name: "Filter" }),
      ).toBeNull();
    });
  });
});
