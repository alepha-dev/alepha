import {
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
import { act } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { DialogProvider } from "../../core/useDialog.tsx";
import { DataTable } from "../DataTable.tsx";
import {
  SAVED_FILTERS_MAX,
  SAVED_FILTERS_MAX_BYTES,
  savedFiltersFit,
} from "../dataTableSavedFilters.ts";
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

const LABELS = { open: "Open", done: "Done" };

const fields = {
  search: { preset: "search" },
  status: {
    schema: z.array(z.enum(["open", "done"])),
    label: "Status",
    operators: "is",
    optionLabel: (value: keyof typeof LABELS) => LABELS[value],
  },
  owner: { schema: z.string(), label: "Owner" },
  // Its options come from a server: an id has no words here.
  member: {
    schema: z.string(),
    label: "Member",
    control: { items: async () => [{ value: "u-1", label: "Ada" }] },
  },
  created: { schema: z.dateRange(), label: "Created" },
  kept: { schema: z.string(), label: "Kept", keepOnPreset: true },
} satisfies DataTableFilterFields;

/**
 * Save filters and Load filters (#Q6378): sets of filters kept under a name,
 * where the table keeps the rest of what it remembers.
 */
describe("DataTable (saved filters)", () => {
  let alepha: Alepha | undefined;
  let values: Record<string, unknown> = {};
  const matchMedia = window.matchMedia;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
    values = {};
    window.localStorage.clear();
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: matchMedia,
    });
  });

  interface MountOptions {
    persistenceKey?: string;
    persist?: DataTablePersistedFacets;
    seedValues?: Record<string, unknown>;
    dialogs?: boolean;
    storage?: Map<string, unknown>;
  }

  const ui = (options: MountOptions) => {
    const storage = options.storage;
    const table = (
      <DataTable<Row, DataTableFilterFields>
        data={[{ id: 1, title: "Alpha" }]}
        columns={columns}
        persistenceKey={options.persistenceKey}
        persist={options.persist}
        persistenceStorage={
          storage && {
            read: (key, suffix) => storage.get(`${key}.${suffix}`),
            write: (key, suffix, value) =>
              void storage.set(`${key}.${suffix}`, value),
          }
        }
        filters={{
          fields,
          seedValues: options.seedValues,
          onChange: (next) => {
            values = next;
          },
        }}
      />
    );
    return (
      <AlephaContext.Provider value={alepha!}>
        {options.dialogs === false ? (
          table
        ) : (
          <DialogProvider>{table}</DialogProvider>
        )}
      </AlephaContext.Provider>
    );
  };

  const mount = async (options: MountOptions) => {
    alepha = Alepha.create().with(AlephaReactRouter).with(AlephaReactI18n);
    await alepha.start();
    const view = render(ui(options));
    await waitFor(() => expect(screen.getByText("Alpha")).toBeTruthy());
    return view;
  };

  const store = (key: string, sets: unknown) =>
    window.localStorage.setItem(`${key}.savedFilters`, JSON.stringify(sets));
  const stored = (key: string) =>
    JSON.parse(window.localStorage.getItem(`${key}.savedFilters`) ?? "null");

  const openMenu = async () => {
    fireEvent.keyDown(screen.getByRole("button", { name: "Filter" }), {
      key: "ArrowDown",
    });
    return screen.findByRole("menu");
  };

  const openSub = async (name: string) => {
    fireEvent.click(await screen.findByRole("menuitem", { name }));
  };

  const prompt = async () => {
    const dialog = await screen.findByRole("alertdialog");
    return {
      dialog,
      input: within(dialog).getByLabelText<HTMLInputElement>("Name"),
      save: () =>
        act(async () => {
          fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
        }),
    };
  };

  const save = async (name?: string) => {
    await openMenu();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Save filters" }),
    );
    const asked = await prompt();
    if (name !== undefined) {
      fireEvent.change(asked.input, { target: { value: name } });
    }
    return asked;
  };

  const set = (key: string) => values[key];
  const isUnset = (value: unknown) =>
    value === undefined ||
    value === "" ||
    (Array.isArray(value) && value.length === 0);

  it("offers a name built from the filters, as the bar words them", async () => {
    await mount({
      persistenceKey: "t",
      seedValues: {
        status: ["open", "done"],
        statusOp: "not",
        owner: "me",
      },
    });

    const asked = await save();
    expect(asked.input.value).toBe("Status: not Open, Done, Owner: me");
    await asked.save();

    expect(stored("t")).toEqual([
      {
        name: "Status: not Open, Done, Owner: me",
        values: { status: ["open", "done"], statusOp: "not", owner: "me" },
      },
    ]);
  });

  it("names a value it has no words for by its filter alone, and a range by its days", async () => {
    await mount({
      persistenceKey: "t",
      seedValues: { member: "u-1", created: ["2026-08-01", "2026-08-03"] },
    });

    const asked = await save();
    expect(asked.input.value).toMatch(/^Member, Created: .*2026 - .*2026$/);
    expect(asked.input.value).not.toContain("u-1");
  });

  it("cuts the name offered, and refuses an empty or a longer one", async () => {
    await mount({
      persistenceKey: "t",
      seedValues: { owner: "x".repeat(200) },
    });

    const asked = await save();
    expect(asked.input.value).toHaveLength(60);
    for (const name of ["  ", "y".repeat(61)]) {
      fireEvent.change(asked.input, { target: { value: name } });
      await asked.save();
      expect(
        within(asked.dialog).getByText("Between 1 and 60 characters."),
      ).toBeTruthy();
    }
    expect(stored("t")).toBeNull();
  });

  it("is disabled with no filter set, and Load is only there once a set is saved", async () => {
    await mount({ persistenceKey: "t" });

    const menu = await openMenu();
    const item = within(menu).getByRole("menuitem", { name: "Save filters" });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(
      within(menu).queryByRole("menuitem", { name: "Load filters" }),
    ).toBeNull();
  });

  it("replaces every current filter with the loaded set", async () => {
    store("t", [{ name: "Mine", values: { owner: "me" } }]);
    await mount({
      persistenceKey: "t",
      seedValues: {
        search: "abc",
        status: ["open"],
        statusOp: "not",
        kept: "k",
      },
    });

    await openMenu();
    await openSub("Load filters");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Mine" }));

    await waitFor(() => expect(set("owner")).toBe("me"));
    for (const key of ["search", "status", "statusOp", "kept"]) {
      expect(isUnset(set(key)), key).toBe(true);
    }
  });

  it("loads a set naming a filter that no longer exists, and one of an older shape", async () => {
    store("t", [
      "not a set",
      { name: "Old", values: { gone: "x", status: "done" } },
    ]);
    await mount({ persistenceKey: "t" });

    await openMenu();
    await openSub("Load filters");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Old" }));

    await waitFor(() => expect(set("status")).toEqual(["done"]));
    expect("gone" in values).toBe(false);
  });

  it("replaces the set already under the name, and removes one", async () => {
    store("t", [
      { name: "A", values: { owner: "old" } },
      { name: "B", values: { owner: "b" } },
    ]);
    await mount({ persistenceKey: "t", seedValues: { owner: "new" } });

    await (await save(" A ")).save();
    expect(stored("t")).toEqual([
      { name: "A", values: { owner: "new" } },
      { name: "B", values: { owner: "b" } },
    ]);

    await openMenu();
    await openSub("Load filters");
    await openSub("Remove saved filters");
    // The set is listed twice: to load it, and to remove it.
    await waitFor(() =>
      expect(screen.getAllByRole("menuitem", { name: "B" })).toHaveLength(2),
    );
    fireEvent.click(screen.getAllByRole("menuitem", { name: "B" })[1]);
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText('Remove "B"?')).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    });
    expect(stored("t")).toEqual([{ name: "A", values: { owner: "new" } }]);
  });

  it("keeps a bounded number of sets, and still replaces one when full", async () => {
    store(
      "t",
      Array.from({ length: SAVED_FILTERS_MAX }, (_, index) => ({
        name: `Set ${index}`,
        values: { owner: "x" },
      })),
    );
    await mount({ persistenceKey: "t", seedValues: { owner: "new" } });

    const asked = await save("One more");
    await asked.save();
    expect(within(asked.dialog).getByText(/No room/)).toBeTruthy();
    expect(stored("t")).toHaveLength(SAVED_FILTERS_MAX);

    fireEvent.change(asked.input, { target: { value: "Set 3" } });
    await asked.save();
    expect(stored("t")[3]).toEqual({ name: "Set 3", values: { owner: "new" } });
    expect(stored("t")).toHaveLength(SAVED_FILTERS_MAX);
  });

  it("counts the bytes the sets take, not their characters", () => {
    const of = (text: string) => [{ name: "A", values: { search: text } }];
    expect(savedFiltersFit(of("x".repeat(SAVED_FILTERS_MAX_BYTES / 2)))).toBe(
      true,
    );
    expect(savedFiltersFit(of("字".repeat(SAVED_FILTERS_MAX_BYTES / 2)))).toBe(
      false,
    );
  });

  it("goes through the table's own storage, even when the last filters are not kept", async () => {
    const storage = new Map<string, unknown>();
    await mount({
      persistenceKey: "t",
      persist: { filters: false },
      storage,
      seedValues: { owner: "me" },
    });

    await (await save("Mine")).save();

    expect(storage.get("t.savedFilters")).toEqual([
      { name: "Mine", values: { owner: "me" } },
    ]);
    expect(storage.has("t.filters")).toBe(false);
    expect(stored("t")).toBeNull();
  });

  it("follows a changed persistenceKey", async () => {
    store("one", [{ name: "First", values: { owner: "1" } }]);
    store("two", [{ name: "Second", values: { owner: "2" } }]);
    const view = await mount({ persistenceKey: "one" });
    view.rerender(ui({ persistenceKey: "two" }));

    await openMenu();
    await openSub("Load filters");
    expect(
      await screen.findByRole("menuitem", { name: "Second" }),
    ).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "First" })).toBeNull();
  });

  it("draws neither without a persistenceKey, nor without a DialogProvider", async () => {
    for (const options of [{}, { persistenceKey: "t", dialogs: false }]) {
      store("t", [{ name: "Mine", values: { owner: "me" } }]);
      const view = await mount({ ...options, seedValues: { owner: "me" } });
      const menu = await openMenu();
      expect(
        within(menu).getByRole("menuitem", { name: "Reset filters" }),
      ).toBeTruthy();
      expect(
        within(menu).queryByRole("menuitem", { name: /Save|Load/ }),
      ).toBeNull();
      view.unmount();
      await alepha?.stop();
    }
  });

  it("saves and loads from the phone's dialog", async () => {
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
    await mount({ persistenceKey: "t", seedValues: { owner: "me" } });
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Filters" }));
    });
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).queryByRole("button", { name: "Load filters" }),
    ).toBeNull();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save filters" }),
    );
    const asked = await prompt();
    fireEvent.change(asked.input, { target: { value: "Mine" } });
    await asked.save();

    fireEvent.click(
      within(dialog).getByRole("button", {
        name: "Reset filters",
        hidden: true,
      }),
    );
    await waitFor(() => expect(isUnset(set("owner"))).toBe(true));
    fireEvent.click(
      await within(dialog).findByRole("button", {
        name: "Load filters",
        hidden: true,
      }),
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Mine", hidden: true }),
    );
    await waitFor(() => expect(set("owner")).toBe("me"));
  });
});
