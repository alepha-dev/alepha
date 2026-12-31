import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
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

const rows: Row[] = [
  { id: 1, title: "Alpha" },
  { id: 2, title: "Beta" },
  { id: 3, title: "Gamma" },
];

const columns = {
  title: { label: "Title", cell: (r: Row) => r.title },
};

/**
 * Keyboard row focus (`keyboard`): J and K (and the arrows) move a focused
 * row, Enter opens it, X ticks it, the page's own keys act on it, and none
 * of them fire while the reader types or holds a modifier.
 */
describe("DataTable (keyboard row focus)", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (ui: React.ReactNode) => {
    alepha = Alepha.create().with(AlephaReactRouter).with(AlephaReactI18n);
    await alepha.start();
    render(
      <AlephaContext.Provider value={alepha}>{ui}</AlephaContext.Provider>,
    );
    await waitFor(() => expect(screen.getByText("Alpha")).toBeTruthy());
  };

  const press = (key: string, init: KeyboardEventInit = {}, target?: Element) =>
    act(() => {
      fireEvent.keyDown(target ?? document.body, { key, ...init });
    });

  const focused = () =>
    document.querySelector("tbody tr[data-focused]")?.textContent ?? null;

  it("moves the focus with J, K and the arrows, and opens the row with Enter", async () => {
    const opened: string[] = [];
    const reported: Array<string | undefined> = [];
    await mount(
      <DataTable<Row>
        data={rows}
        columns={columns}
        onRowClick={(row) => opened.push(row.title)}
        keyboard={{ onFocusChange: (row) => reported.push(row?.title) }}
      />,
    );

    expect(focused()).toBeNull();
    press("j");
    expect(focused()).toBe("Alpha");
    press("j");
    press("ArrowDown");
    expect(focused()).toBe("Gamma");
    // The last row holds: no wrap.
    press("j");
    expect(focused()).toBe("Gamma");
    press("k");
    press("ArrowUp");
    expect(focused()).toBe("Alpha");

    press("Enter");
    expect(opened).toEqual(["Alpha"]);
    expect(reported).toEqual(["Alpha", "Beta", "Gamma", "Beta", "Alpha"]);
  });

  it("follows the row's first link when there is no row click", async () => {
    const followed: string[] = [];
    await mount(
      <DataTable<Row>
        data={rows}
        keyboard
        columns={{
          title: {
            label: "Title",
            cell: (r: Row) => (
              <a
                href={`#${r.title}`}
                onClick={(event) => {
                  event.preventDefault();
                  followed.push(r.title);
                }}
              >
                {r.title}
              </a>
            ),
          },
        }}
      />,
    );

    press("j");
    press("j");
    press("Enter");
    expect(followed).toEqual(["Beta"]);
  });

  it("ticks the focused row with X and runs the page's own keys on it", async () => {
    const edited: string[] = [];
    await mount(
      <DataTable<Row>
        data={rows}
        columns={columns}
        bulkActions={[{ label: "Archive", onClick: () => {} }]}
        keyboard={{
          keys: [
            { key: "e", label: "Edit", onKey: (row) => edited.push(row.title) },
          ],
        }}
      />,
    );

    // Nothing is focused yet: the page's key has no row to act on.
    press("e");
    expect(edited).toEqual([]);

    press("j");
    press("x");
    const boxes = screen.getAllByRole("checkbox", { name: "Select row" });
    expect(boxes[0].getAttribute("aria-checked")).toBe("true");
    press("E");
    expect(edited).toEqual(["Alpha"]);
  });

  it("ignores keys typed in a field or pressed with a modifier", async () => {
    await mount(
      <DataTable<Row>
        data={rows}
        columns={columns}
        keyboard
        toolbar={<input aria-label="Probe" />}
      />,
    );

    press("j", {}, screen.getByLabelText("Probe"));
    expect(focused()).toBeNull();
    press("j", { ctrlKey: true });
    press("j", { metaKey: true });
    press("j", { altKey: true });
    press("j", { shiftKey: true });
    expect(focused()).toBeNull();

    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    document.body.append(editable);
    press("j", {}, editable);
    expect(focused()).toBeNull();
    editable.remove();

    press("j");
    expect(focused()).toBe("Alpha");
  });

  it("focuses a clicked row, and lists the keys in the footer", async () => {
    await mount(
      <DataTable<Row>
        data={rows}
        columns={columns}
        bulkActions={[{ label: "Archive", onClick: () => {} }]}
        keyboard={{ keys: [{ key: "e", label: "Edit", onKey: () => {} }] }}
      />,
    );

    fireEvent.click(screen.getByText("Beta"));
    expect(focused()).toBe("Beta");

    const hints = document.querySelector("[data-key-hints]");
    expect(hints?.textContent).toBe("JKMoveEnterOpenXSelectEEdit");
    expect(hints?.querySelectorAll('[data-slot="kbd"]').length).toBe(5);
  });

  it("lists the keys in a footer-style bar on a flat table without a footer", async () => {
    await mount(
      <DataTable<Row>
        data={rows}
        columns={columns}
        pagination={false}
        flat
        keyboard
        chromeClassName="probe-chrome"
      />,
    );

    const bar = document.querySelector("[data-key-hints]");
    expect(bar?.textContent).toBe("JKMoveEnterOpen");
    for (const name of ["chrome", "border-t", "p-2", "probe-chrome"]) {
      expect(bar?.classList.contains(name)).toBe(true);
    }
  });

  it("lists the keys under the rows, with no bar, on a framed table without a footer", async () => {
    await mount(
      <DataTable<Row>
        data={rows}
        columns={columns}
        pagination={false}
        keyboard
      />,
    );

    const hints = document.querySelector("[data-key-hints]");
    expect(hints?.textContent).toBe("JKMoveEnterOpen");
    expect(hints?.classList.contains("chrome")).toBe(false);
  });

  it("does nothing while it is off", async () => {
    const opened: string[] = [];
    await mount(
      <DataTable<Row>
        data={rows}
        columns={columns}
        onRowClick={(row) => opened.push(row.title)}
      />,
    );
    press("j");
    press("Enter");
    expect(focused()).toBeNull();
    expect(opened).toEqual([]);
    expect(document.querySelector("[data-key-hints]")).toBeNull();
  });
});
