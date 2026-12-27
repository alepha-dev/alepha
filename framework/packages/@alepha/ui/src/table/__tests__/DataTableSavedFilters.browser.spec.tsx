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
 * The Presets menu (#Q6378, #Q6437): sets of filters kept under a name, where
 * the table keeps the rest of what it remembers.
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
    await openSub("Presets");
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Save preset" }),
    );
    const asked = await prompt();
    if (name !== undefined) {
      fireEvent.change(asked.input, { target: { value: name } });
    }
    return asked;
  };

  const confirmDelete = async (name: string) => {
    const dialog = await screen.findByRole("alertdialog");
    expect(
      within(dialog).getByText(`Delete the preset "${name}"?`),
    ).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    });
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

  it("ends the Filter menu with Presets then Clear filters, and Presets starts with Save preset", async () => {
    await mount({ persistenceKey: "t" });

    const menu = await openMenu();
    const names = within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.textContent);
    expect(names.slice(-2)).toEqual(["Presets", "Clear filters"]);

    // Nothing set and nothing saved: Save alone, disabled, no separator.
    await openSub("Presets");
    const item = await screen.findByRole("menuitem", { name: "Save preset" });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    const sub = item.closest<HTMLElement>("[role=menu]")!;
    expect(within(sub).getAllByRole("menuitem")).toHaveLength(1);
    expect(within(sub).queryByRole("separator")).toBeNull();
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
    await openSub("Presets");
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
    await openSub("Presets");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Old" }));

    await waitFor(() => expect(set("status")).toEqual(["done"]));
    expect("gone" in values).toBe(false);
  });

  it("replaces the set already under the name, and the trash icon deletes one without applying it", async () => {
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
    await openSub("Presets");
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Delete preset B" }),
    );
    await confirmDelete("B");
    expect(stored("t")).toEqual([{ name: "A", values: { owner: "new" } }]);
    expect(set("owner")).toBe("new");
  });

  it("keeps a preset whose deletion is cancelled", async () => {
    const sets = [{ name: "A", values: { owner: "a" } }];
    store("t", sets);
    await mount({ persistenceKey: "t", seedValues: { owner: "me" } });

    await openMenu();
    await openSub("Presets");
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Delete preset A" }),
    );
    const dialog = await screen.findByRole("alertdialog");
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    });
    expect(stored("t")).toEqual(sets);
    expect(set("owner")).toBe("me");
  });

  it("reaches the trash icon with the arrow keys", async () => {
    store("t", [
      { name: "A", values: { owner: "a" } },
      { name: "B", values: { owner: "b" } },
    ]);
    await mount({ persistenceKey: "t", seedValues: { owner: "me" } });

    await openMenu();
    await openSub("Presets");
    const line = await screen.findByRole("menuitem", { name: "A" });
    act(() => line.focus());
    fireEvent.keyDown(line, { key: "ArrowDown" });
    const trash = screen.getByRole("menuitem", { name: "Delete preset A" });
    await waitFor(() => expect(document.activeElement).toBe(trash));
    fireEvent.keyDown(trash, { key: "Enter" });
    fireEvent.keyUp(trash, { key: "Enter" });
    await confirmDelete("A");
    expect(stored("t")).toEqual([{ name: "B", values: { owner: "b" } }]);
    expect(set("owner")).toBe("me");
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
    await openSub("Presets");
    expect(
      await screen.findByRole("menuitem", { name: "Second" }),
    ).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "First" })).toBeNull();
  });

  it("draws no Presets without a persistenceKey, nor without a DialogProvider", async () => {
    for (const options of [{}, { persistenceKey: "t", dialogs: false }]) {
      store("t", [{ name: "Mine", values: { owner: "me" } }]);
      const view = await mount({ ...options, seedValues: { owner: "me" } });
      const menu = await openMenu();
      expect(
        within(menu).getByRole("menuitem", { name: "Clear filters" }),
      ).toBeTruthy();
      expect(
        within(menu).queryByRole("menuitem", { name: "Presets" }),
      ).toBeNull();
      view.unmount();
      await alepha?.stop();
    }
  });

  it("saves, applies and deletes from the phone's dialog", async () => {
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
    const openPresets = async () =>
      fireEvent.click(
        await within(dialog).findByRole("button", {
          name: "Presets",
          hidden: true,
        }),
      );
    await openPresets();
    fireEvent.click(
      await screen.findByRole("menuitem", {
        name: "Save preset",
        hidden: true,
      }),
    );
    const asked = await prompt();
    fireEvent.change(asked.input, { target: { value: "Mine" } });
    await asked.save();

    fireEvent.click(
      within(dialog).getByRole("button", {
        name: "Clear filters",
        hidden: true,
      }),
    );
    await waitFor(() => expect(isUnset(set("owner"))).toBe(true));
    await openPresets();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Mine", hidden: true }),
    );
    await waitFor(() => expect(set("owner")).toBe("me"));

    await openPresets();
    fireEvent.click(
      await screen.findByRole("menuitem", {
        name: "Delete preset Mine",
        hidden: true,
      }),
    );
    await confirmDelete("Mine");
    expect(stored("t") ?? []).toEqual([]);
    expect(set("owner")).toBe("me");
  });
});
