import { I18n } from "@lore/core/web";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { afterEach, describe, expect, it } from "vitest";

import type { FolioColumnResource } from "../../../../../../api/schemas/folioColumnResourceSchema.ts";
import type { FolioRowResource } from "../../../../../../api/schemas/folioRowResourceSchema.ts";
import { RememberI18n } from "../../../../services/RememberI18n.ts";
// Imported at the top of the spec, not lazily: the document loads the grid
// as a lazy chunk, and a jsdom waitFor races a chunk still loading.
import FolioTableGrid, { type FolioTableGridProps } from "./FolioTableGrid.tsx";

// A date cell's control preloads the calendar, a lazy chunk, on focus. Left
// to the date tests, it finished loading (react-day-picker and date-fns,
// seconds on a busy machine) inside whichever later test awaited first, the
// reference cell's (#Q6281). Here rather than in a hook, whose time is limited
// as a test's is.
await import("@alepha/ui/calendar");

const columns: FolioColumnResource[] = [
  { id: "n", position: 0, name: "Name", type: "text", options: {} },
  { id: "d", position: 1, name: "Done", type: "checkbox", options: {} },
  { id: "p", position: 2, name: "Price", type: "number", options: {} },
];

const rowsOf = (count: number): FolioRowResource[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    number: i + 1,
    position: i + 1,
    version: 0,
    cells: { n: `Row ${i + 1}`, d: i % 2 === 0, p: i },
    createdAt: "",
    updatedAt: "",
  }));

/**
 * The grid (#Q3516): keyboard, editing, clipboard, virtualisation and the
 * read-only member.
 */
describe("FolioTableGrid", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (props: Partial<FolioTableGridProps> = {}) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(RememberI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    const calls = {
      write: [] as Array<[number, string, string]>,
      paste: [] as Array<[number[], string[], string[][]]>,
      clear: [] as Array<Array<{ number: number; columnIds: string[] }>>,
      versions: [] as number[],
      lost: [] as string[],
    };
    const app = alepha;
    const draw = (over: Partial<FolioTableGridProps> = {}) => (
      <AlephaContext.Provider value={app}>
        <FolioTableGrid
          columns={columns}
          rows={rowsOf(3)}
          readOnly={false}
          conflicts={[]}
          renderHeader={(column) => <span>{column.name}</span>}
          onWriteCell={(row, columnId, text) => {
            calls.write.push([row.number, columnId, text]);
            calls.versions.push(row.version);
          }}
          onEditLost={(text) => calls.lost.push(text)}
          onPaste={(target, range) =>
            calls.paste.push([
              target.rows.map((row) => row.number),
              target.columnIds,
              range,
            ])
          }
          onClear={(cells) =>
            calls.clear.push(
              cells.map((it) => ({
                number: it.row.number,
                columnIds: it.columnIds,
              })),
            )
          }
          onInsertBelow={() => {}}
          onDeleteRows={() => {}}
          onMoveRow={() => {}}
          {...props}
          {...over}
        />
      </AlephaContext.Provider>
    );
    const view = render(draw());
    const grid = screen.getByRole("grid");
    // What a live reload does: the same grid, handed other rows or columns.
    const reload = (over: Partial<FolioTableGridProps>) =>
      view.rerender(draw(over));
    return { view, grid, calls, reload };
  };

  const focusedCell = () =>
    document.querySelector<HTMLElement>("[role=gridcell].ring-2");

  it("moves with the arrows and Tab, and selects a range with Shift", async () => {
    const { grid } = await mount();
    grid.focus();
    fireEvent.focus(grid);
    expect(focusedCell()?.textContent).toBe("Row 1");

    fireEvent.keyDown(grid, { key: "ArrowDown" });
    expect(focusedCell()?.textContent).toBe("Row 2");
    fireEvent.keyDown(grid, { key: "Tab" });
    fireEvent.keyDown(grid, { key: "Tab" });
    expect(focusedCell()?.getAttribute("data-column-id")).toBe("p");
    fireEvent.keyDown(grid, { key: "ArrowUp", shiftKey: true });
    expect(
      document.querySelectorAll("[role=gridcell][aria-selected=true]"),
    ).toHaveLength(2);
  });

  it("edits with Enter, commits with Enter and moves down", async () => {
    const { grid, calls } = await mount();
    fireEvent.focus(grid);
    fireEvent.keyDown(grid, { key: "Enter" });
    const input = screen.getByTestId("folio-cell-editor") as HTMLInputElement;
    expect(input.value).toBe("Row 1");
    fireEvent.change(input, { target: { value: "Renamed" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(calls.write).toEqual([[1, "n", "Renamed"]]);
    expect(focusedCell()?.textContent).toBe("Row 2");
  });

  it("edits a text or number cell in a flush input, with no icon and no frame (#Q3715)", async () => {
    const { grid, calls } = await mount();
    fireEvent.focus(grid);
    fireEvent.keyDown(grid, { key: "Enter" });
    const input = screen.getByTestId("folio-cell-editor") as HTMLInputElement;
    expect(input.className).toMatch(/\bborder-0\b/);
    expect(input.className).toMatch(/\brounded-none\b/);
    expect(input.className).not.toMatch(/\bps-9\b/);
    const cell = input.closest("[role=gridcell]")!;
    expect(cell.querySelector("svg")).toBeNull();

    // Tab commits and moves right, onto the checkbox column.
    fireEvent.change(input, { target: { value: "Tabbed" } });
    fireEvent.keyDown(input, { key: "Tab" });
    expect(calls.write).toEqual([[1, "n", "Tabbed"]]);
    expect(focusedCell()?.getAttribute("data-column-id")).toBe("d");

    // A number cell edits flush too, and leaving it commits.
    fireEvent.keyDown(grid, { key: "Tab" });
    fireEvent.keyDown(grid, { key: "Enter" });
    const number = screen.getByTestId("folio-cell-editor") as HTMLInputElement;
    expect(number.className).toMatch(/\bborder-0\b/);
    fireEvent.change(number, { target: { value: "42" } });
    fireEvent.blur(number);
    expect(calls.write).toEqual([
      [1, "n", "Tabbed"],
      [1, "p", "42"],
    ]);
  });

  it("cancels with Escape, writing nothing", async () => {
    const { grid, calls } = await mount();
    fireEvent.focus(grid);
    fireEvent.keyDown(grid, { key: "Enter" });
    const input = screen.getByTestId("folio-cell-editor");
    fireEvent.change(input, { target: { value: "Lost" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByTestId("folio-cell-editor")).toBeNull();
    expect(calls.write).toEqual([]);
  });

  it("starts editing with the character typed on a focused cell", async () => {
    const { grid } = await mount();
    fireEvent.focus(grid);
    fireEvent.keyDown(grid, { key: "x" });
    const input = screen.getByTestId("folio-cell-editor") as HTMLInputElement;
    expect(input.value).toBe("x");
  });

  it("opens a date cell's picker on a typed key, never with the key as its value", async () => {
    const { grid, calls } = await mount({
      columns: [
        { id: "d", position: 0, name: "Due", type: "date", options: {} },
      ],
      rows: rowsOf(1).map((row) => ({ ...row, cells: { d: "2026-11-20" } })),
    });
    fireEvent.focus(grid);
    fireEvent.keyDown(grid, { key: "2" });
    expect(screen.getByTestId("folio-cell-editor").textContent).toMatch(
      /2026|Nov/,
    );
    expect(calls.write).toEqual([]);
  });

  it("puts the keyboard on a select's or a date's control when it opens", async () => {
    const { grid } = await mount({
      columns: [
        {
          id: "s",
          position: 0,
          name: "Owner",
          type: "select",
          options: { choices: [{ id: "a", label: "Ana" }] },
        },
        { id: "d", position: 1, name: "Due", type: "date", options: {} },
      ],
      rows: rowsOf(1).map((row) => ({ ...row, cells: {} })),
    });
    fireEvent.focus(grid);
    fireEvent.keyDown(grid, { key: "Enter" });
    const editor = screen.getByTestId("folio-cell-editor");
    expect(editor.closest(".w-full")?.contains(document.activeElement)).toBe(
      true,
    );
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    fireEvent.keyDown(grid, { key: "ArrowRight" });
    fireEvent.keyDown(grid, { key: "Enter" });
    expect(
      screen
        .getByTestId("folio-cell-editor")
        .closest(".w-full")
        ?.contains(document.activeElement),
    ).toBe(true);
  });

  it("picks a select's option with Enter, and writes that option", async () => {
    const { grid, calls } = await mount({
      columns: [
        {
          id: "s",
          position: 0,
          name: "Owner",
          type: "select",
          options: {
            choices: [
              { id: "a", label: "Ana" },
              { id: "b", label: "Ben" },
            ],
          },
        },
      ],
      rows: rowsOf(1).map((row) => ({ ...row, cells: {} })),
    });
    fireEvent.focus(grid);
    fireEvent.keyDown(grid, { key: "Enter" });
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" });
    const option = await screen.findByRole("option", { name: "Ben" });
    fireEvent.keyDown(option, { key: "Enter" });
    await waitFor(() => expect(calls.write).toEqual([[1, "s", "Ben"]]));
  });

  it("toggles a checkbox with Space, and empties the selection with Delete", async () => {
    const { grid, calls } = await mount();
    fireEvent.focus(grid);
    fireEvent.keyDown(grid, { key: "ArrowRight" });
    fireEvent.keyDown(grid, { key: " " });
    expect(calls.write).toEqual([[1, "d", "false"]]);
    fireEvent.keyDown(grid, { key: "ArrowDown", shiftKey: true });
    fireEvent.keyDown(grid, { key: "Delete" });
    expect(calls.clear).toEqual([
      [
        { number: 1, columnIds: ["d"] },
        { number: 2, columnIds: ["d"] },
      ],
    ]);
  });

  it("copies a range as tab-separated text, and pastes one at the focus", async () => {
    const { grid, calls } = await mount();
    fireEvent.focus(grid);
    fireEvent.keyDown(grid, { key: "ArrowDown", shiftKey: true });
    fireEvent.keyDown(grid, { key: "ArrowRight", shiftKey: true });
    fireEvent.keyDown(grid, { key: "ArrowRight", shiftKey: true });
    const written: Record<string, string> = {};
    fireEvent.copy(grid, {
      clipboardData: {
        setData: (type: string, value: string) => {
          written[type] = value;
        },
      },
    });
    expect(written["text/plain"]).toBe("Row 1\ttrue\t0\nRow 2\tfalse\t1");

    fireEvent.paste(grid, {
      clipboardData: { getData: () => "a\tb\nc\td" },
    });
    expect(calls.paste).toEqual([
      [
        [1, 2, 3],
        ["n", "d", "p"],
        [
          ["a", "b"],
          ["c", "d"],
        ],
      ],
    ]);
  });

  const selectedCells = () =>
    [
      ...document.querySelectorAll<HTMLElement>(
        "[role=gridcell][aria-selected=true]",
      ),
    ].map(
      (cell) =>
        `${cell.closest<HTMLElement>("[role=row]")?.dataset.rowNumber}${cell.dataset.columnId}`,
    );

  /**
   * The rows 1 to `count` in the order given, any new number included.
   */
  const ordered = (...numbers: number[]) =>
    numbers.map((number) => rowsOf(9)[number - 1]!);

  it("keeps the selection on its rows when others are added, deleted or moved: Delete empties those only (#Q6278)", async () => {
    const { grid, calls, reload } = await mount();
    fireEvent.focus(grid);
    fireEvent.keyDown(grid, { key: "ArrowDown" });
    fireEvent.keyDown(grid, { key: "ArrowDown", shiftKey: true });
    expect(selectedCells()).toEqual(["2n", "3n"]);

    // Row 1 deleted, row 9 added above, row 8 added between the two selected.
    reload({ rows: ordered(9, 2, 8, 3) });
    expect(selectedCells()).toEqual(["2n", "3n"]);
    expect(focusedCell()?.textContent).toBe("Row 3");
    fireEvent.keyDown(grid, { key: "Delete" });

    // The two rows swapped: still the same two.
    reload({ rows: ordered(3, 9, 2) });
    fireEvent.keyDown(grid, { key: "Delete" });
    const both = [
      { number: 2, columnIds: ["n"] },
      { number: 3, columnIds: ["n"] },
    ];
    expect(calls.clear).toEqual([both, both.toReversed()]);

    // An arrow goes on from where the focused row is now.
    fireEvent.keyDown(grid, { key: "ArrowDown" });
    expect(focusedCell()?.textContent).toBe("Row 9");
  });

  it("pastes on the selected rows after others shifted, skipping one that landed between them (#Q6278)", async () => {
    const { grid, calls, reload } = await mount();
    fireEvent.focus(grid);
    fireEvent.keyDown(grid, { key: "ArrowDown" });
    fireEvent.keyDown(grid, { key: "ArrowDown", shiftKey: true });
    reload({
      rows: ordered(9, 2, 8, 3, 7),
      columns: [columns[2]!, columns[0]!, columns[1]!],
    });
    fireEvent.paste(grid, { clipboardData: { getData: () => "a\nb" } });
    expect(calls.paste).toEqual([
      [
        [2, 3, 7],
        ["n", "d"],
        [["a"], ["b"]],
      ],
    ]);
  });

  it("selects the cell of the first click, not the first cell (#Q6278)", async () => {
    const { grid, calls } = await mount();
    fireEvent.click(screen.getByText("Row 3"));
    expect(document.activeElement).toBe(grid);
    expect(selectedCells()).toEqual(["3n"]);
    fireEvent.keyDown(grid, { key: "Delete" });
    expect(calls.clear).toEqual([[{ number: 3, columnIds: ["n"] }]]);
  });

  it("drops the selection once the focused row is gone, and then writes nowhere (#Q6278)", async () => {
    const { grid, calls, reload } = await mount();
    fireEvent.focus(grid);
    fireEvent.keyDown(grid, { key: "ArrowRight" });
    fireEvent.keyDown(grid, { key: "ArrowDown", shiftKey: true });
    reload({ rows: ordered(1, 3) });
    expect(selectedCells()).toEqual([]);

    fireEvent.keyDown(grid, { key: "Delete" });
    fireEvent.keyDown(grid, { key: " " });
    fireEvent.keyDown(grid, { key: "x" });
    fireEvent.paste(grid, { clipboardData: { getData: () => "a" } });
    expect(calls).toMatchObject({ write: [], paste: [], clear: [] });
    expect(screen.queryByTestId("folio-cell-editor")).toBeNull();

    // It does not come back with its row, and an arrow starts over.
    reload({ rows: rowsOf(3) });
    expect(selectedCells()).toEqual([]);
    fireEvent.keyDown(grid, { key: "ArrowDown" });
    expect(selectedCells()).toEqual(["1n"]);
  });

  it("drops the selection once any row or column of it is gone, so a paste as tall as it was reaches no other row (#Q6278)", async () => {
    const { grid, calls, reload } = await mount();
    fireEvent.focus(grid);
    fireEvent.keyDown(grid, { key: "ArrowDown", shiftKey: true });
    reload({ rows: ordered(2, 3) });
    expect(selectedCells()).toEqual([]);
    fireEvent.paste(grid, { clipboardData: { getData: () => "a\nb" } });

    reload({});
    fireEvent.keyDown(grid, { key: "ArrowDown" });
    fireEvent.keyDown(grid, { key: "ArrowRight", shiftKey: true });
    expect(selectedCells()).toEqual(["1n", "1d"]);
    reload({ columns: columns.slice(1) });
    expect(selectedCells()).toEqual([]);
    fireEvent.paste(grid, { clipboardData: { getData: () => "a\tb" } });
    fireEvent.keyDown(grid, { key: "Delete" });
    expect(calls).toMatchObject({ write: [], paste: [], clear: [] });
  });

  it("draws only the rows in view of a 2,000 row table", async () => {
    await mount({ rows: rowsOf(2000) });
    const drawn = document.querySelectorAll(
      "[data-slot=folio-grid-body] [role=row]",
    ).length;
    expect(drawn).toBeGreaterThan(0);
    expect(drawn).toBeLessThan(60);
    expect(screen.getByRole("grid").getAttribute("aria-rowcount")).toBe("2001");
  });

  it("offers no editor, menu or drag handle to a reader", async () => {
    const { grid, calls } = await mount({ readOnly: true });
    fireEvent.focus(grid);
    fireEvent.keyDown(grid, { key: "Enter" });
    fireEvent.keyDown(grid, { key: "x" });
    expect(screen.queryByTestId("folio-cell-editor")).toBeNull();
    expect(document.querySelector("[draggable]")).toBeNull();
    expect(screen.queryByRole("button", { name: /Row 1/ })).toBeNull();
    fireEvent.keyDown(grid, { key: "Delete" });
    expect(calls.clear).toEqual([]);
  });
  it("offers the [[# picker's entries in a reference cell, and writes the pick", async () => {
    const { grid, calls } = await mount({
      columns: [
        { id: "r", position: 0, name: "See", type: "reference", options: {} },
      ],
      rows: rowsOf(1).map((row) => ({ ...row, cells: {} })),
      referenceSuggestions: [
        { token: "#F3", label: "Hosting decision" },
        { token: "#Q12", label: "Move the DNS" },
      ],
    });
    fireEvent.focus(grid);
    fireEvent.keyDown(grid, { key: "Enter" });
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" });
    expect(
      await screen.findByRole("option", { name: "#F3 Hosting decision" }),
    ).toBeTruthy();
    fireEvent.click(
      await screen.findByRole("option", { name: "#Q12 Move the DNS" }),
    );
    await waitFor(() => expect(calls.write).toEqual([[1, "r", "#Q12"]]));
  });

  describe("a table reloaded under an open editor (#Q6263)", () => {
    const editor = () =>
      screen.getByTestId("folio-cell-editor") as HTMLInputElement;

    const typeIn = (grid: HTMLElement, text: string) => {
      fireEvent.focus(grid);
      fireEvent.keyDown(grid, { key: "ArrowDown" });
      fireEvent.keyDown(grid, { key: "Enter" });
      fireEvent.change(editor(), { target: { value: text } });
    };

    it("writes a row changed elsewhere against the version that was opened", async () => {
      const { grid, calls, reload } = await mount();
      typeIn(grid, "Theirs");
      reload({
        rows: rowsOf(3).map((row) =>
          row.number === 2
            ? { ...row, version: 1, cells: { ...row.cells, n: "Mine" } }
            : row,
        ),
      });
      expect(editor().value).toBe("Theirs");
      fireEvent.keyDown(editor(), { key: "Enter" });
      expect(calls.write).toEqual([[2, "n", "Theirs"]]);
      expect(calls.versions).toEqual([0]);
    });

    it("writes nothing for a cell left as it was opened, even one changed elsewhere", async () => {
      const { grid, calls, reload } = await mount();
      fireEvent.focus(grid);
      fireEvent.keyDown(grid, { key: "Enter" });
      reload({
        rows: rowsOf(3).map((row) => ({
          ...row,
          version: 1,
          cells: { ...row.cells, n: "Mine" },
        })),
      });
      fireEvent.keyDown(editor(), { key: "Enter" });
      expect(calls.write).toEqual([]);
    });

    it("follows its row when rows are added, deleted or moved above it", async () => {
      const { grid, calls, reload } = await mount();
      typeIn(grid, "Typed");
      const [one, two, three] = rowsOf(3);
      const four = { ...one, id: "added", number: 4 };
      for (const rows of [
        [four, one, two, three],
        [two, three],
        [three, one, two],
      ]) {
        reload({ rows });
        expect(editor().value).toBe("Typed");
        expect(
          editor()
            .closest("[data-row-number]")
            ?.getAttribute("data-row-number"),
        ).toBe("2");
      }
      reload({ rows: [two, three, one] });
      fireEvent.keyDown(editor(), { key: "Enter" });
      expect(calls.write).toEqual([[2, "n", "Typed"]]);
      // The focus goes down from where the row is now.
      expect(focusedCell()?.textContent).toBe("Row 3");
    });

    it("follows its column when columns shift", async () => {
      const { grid, calls, reload } = await mount();
      typeIn(grid, "Typed");
      reload({ columns: [columns[2], columns[1], columns[0]] });
      expect(editor().value).toBe("Typed");
      fireEvent.keyDown(editor(), { key: "Enter" });
      expect(calls.write).toEqual([[2, "n", "Typed"]]);
    });

    it("closes and says so when its row or its column is gone", async () => {
      const { grid, calls, reload } = await mount();
      typeIn(grid, "Typed");
      reload({ rows: rowsOf(3).filter((row) => row.number !== 2) });
      expect(screen.queryByTestId("folio-cell-editor")).toBeNull();
      expect(calls.lost).toEqual(["Typed"]);

      // The keyboard works again, on another cell.
      reload({});
      fireEvent.keyDown(grid, { key: "Enter" });
      fireEvent.change(editor(), { target: { value: "Again" } });
      reload({ columns: columns.slice(1) });
      expect(screen.queryByTestId("folio-cell-editor")).toBeNull();
      expect(calls.lost).toEqual(["Typed", "Again"]);
      expect(calls.write).toEqual([]);
    });

    it("keeps the editor of a row pushed out of the rows drawn", async () => {
      const { grid, calls, reload } = await mount();
      typeIn(grid, "Typed");
      const added = rowsOf(100).map((row) => ({
        ...row,
        id: `added-${row.number}`,
        number: row.number + 100,
      }));
      reload({ rows: [...added, ...rowsOf(3)] });
      expect(editor().value).toBe("Typed");
      fireEvent.keyDown(editor(), { key: "Enter" });
      expect(calls.write).toEqual([[2, "n", "Typed"]]);
    });

    it("writes a refused value again on Enter, never on leaving its cell", async () => {
      const { grid, calls } = await mount({
        conflicts: [{ rowNumber: 1, columnId: "n", value: "Theirs" }],
      });
      fireEvent.focus(grid);
      fireEvent.keyDown(grid, { key: "Enter" });
      expect(editor().value).toBe("Theirs");
      fireEvent.blur(editor());
      expect(calls.write).toEqual([]);
      fireEvent.keyDown(grid, { key: "Enter" });
      fireEvent.keyDown(editor(), { key: "Enter" });
      expect(calls.write).toEqual([[1, "n", "Theirs"]]);
    });

    it("leaves an open select when another cell is clicked", async () => {
      const { grid, calls } = await mount({
        columns: [
          columns[0],
          {
            id: "s",
            position: 1,
            name: "Owner",
            type: "select",
            options: { choices: [{ id: "a", label: "Ana" }] },
          },
        ],
      });
      fireEvent.focus(grid);
      fireEvent.keyDown(grid, { key: "ArrowRight" });
      fireEvent.keyDown(grid, { key: "Enter" });
      expect(screen.getByTestId("folio-cell-editor")).toBeTruthy();
      fireEvent.click(screen.getByRole("gridcell", { name: "Name, row 3" }));
      expect(screen.queryByTestId("folio-cell-editor")).toBeNull();
      expect(focusedCell()?.textContent).toBe("Row 3");
      expect(calls.write).toEqual([]);
    });
  });
});
