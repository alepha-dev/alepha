import { describe, it } from "vitest";

import {
  FOLIO_MENUS,
  type FolioActionState,
  folioMenuItems,
  folioMenuSections,
  folioShortcutBindings,
  isFolioActionEnabled,
} from "./folioMenuModel.ts";

describe("the folio menu model", () => {
  it("keeps the reading-size group out of the action items", async ({
    expect,
  }) => {
    // The group is a third entry kind beside `{ separator: true }`, and it
    // carries no `FolioActionId`: it writes an atom instead of dispatching.
    // If it leaked into `folioMenuItems()` it would reach
    // `FolioActionHandlers`, which is an exhaustive map, and
    // `folioShortcutBindings()`, which reads `.binding` off every item.
    const view = FOLIO_MENUS.find((menu) => menu.id === "view");
    expect(view?.entries.some((entry) => "radio" in entry)).toBe(true);

    expect(folioMenuItems().some((item) => "radio" in item)).toBe(false);
    expect(folioMenuItems().every((item) => typeof item.id === "string")).toBe(
      true,
    );
  });

  it("binds a shortcut for every item that advertises one", async ({
    expect,
  }) => {
    const bound = folioMenuItems().filter((item) => item.binding);

    expect(folioShortcutBindings().size).toBe(bound.length);
  });

  it("offers a file what a file can do, and nothing of a text", ({
    expect,
  }) => {
    const enabled = folioMenuItems()
      .filter((item) =>
        isFolioActionEnabled(item.id, {
          locked: false,
          isNew: false,
          dirty: false,
          isProtected: false,
          isPinned: false,
          isFile: true,
          editing: true,
        }),
      )
      .map((item) => item.id);

    expect(enabled).toEqual([
      "folio.new",
      "folio.newDirectory",
      "folio.keep",
      "folio.move",
      "folio.editSummary",
      "folio.export",
      "history.revisions",
      "view.tree",
      "view.inspector",
      "view.focus",
      "folio.recentlyDeleted",
      "folio.delete",
    ]);
  });
});

describe("the folio menu, section by section", () => {
  const open: FolioActionState = {
    locked: false,
    isNew: false,
    dirty: false,
    isProtected: false,
    isPinned: false,
    editing: true,
  };
  const listed = (state: FolioActionState) =>
    folioMenuSections(state).map((section) => [
      section.id,
      ...section.entries.flatMap((entry) =>
        "id" in entry ? [entry.id] : "radio" in entry ? [entry.radio.id] : [],
      ),
    ]);

  it("lists every action that has no button of its own", ({ expect }) => {
    const shown = new Set(
      [open, { ...open, isTable: true }]
        .flatMap(folioMenuSections)
        .flatMap((section) => section.entries)
        .flatMap((entry) => ("id" in entry ? [entry.id] : [])),
    );
    for (const item of folioMenuItems()) {
      expect(shown.has(item.id), item.id).toBe(!item.button);
    }
  });

  it("drops Edit and Insert while reading", ({ expect }) => {
    expect(listed({ ...open, editing: false }).map(([id]) => id)).toEqual([
      "folio",
      "view",
      "manage",
    ]);
  });

  it("keeps a table's inserts and none of Markdown's", ({ expect }) => {
    const sections = listed({ ...open, isTable: true });
    expect(sections.find(([id]) => id === "insert")).toEqual([
      "insert",
      "insert.row",
      "insert.column",
    ]);
    expect(sections.some(([id]) => id === "edit")).toBe(false);
  });

  it("offers no write to a reader who has none", ({ expect }) => {
    expect(listed({ ...open, editing: false, readOnly: true })).toEqual([
      ["folio", "folio.export"],
      ["view", "edit.find", "view.mode", "view.focus", "view.textSize"],
      ["manage", "folio.recentlyDeleted"],
    ]);
  });

  it("keeps the deleted folios and focus with nothing open", ({ expect }) => {
    expect(listed({ ...open, editing: false, noFolio: true })).toEqual([
      ["view", "view.focus"],
      ["manage", "folio.recentlyDeleted"],
    ]);
  });

  it("starts and ends no section on a separator", ({ expect }) => {
    for (const state of [open, { ...open, isTable: true }]) {
      for (const section of folioMenuSections(state)) {
        expect("separator" in section.entries[0]).toBe(false);
        expect("separator" in section.entries.at(-1)!).toBe(false);
      }
    }
  });
});
