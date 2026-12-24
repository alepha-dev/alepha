import { I18n } from "@lore/core/web";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import type { FolioColumnResource } from "../../../../../../api/schemas/folioColumnResourceSchema.ts";
import type { FolioRowResource } from "../../../../../../api/schemas/folioRowResourceSchema.ts";
import { RememberI18n } from "../../../../services/RememberI18n.ts";
import FolioTableRowSheet, {
  type FolioTableRowSheetProps,
} from "./FolioTableRowSheet.tsx";
import type { FolioCellWrite } from "./useFolioTable.ts";

const columns: FolioColumnResource[] = [
  { id: "n", position: 0, name: "Name", type: "text", options: {} },
  { id: "o", position: 1, name: "Note", type: "text", options: {} },
];

const rowAt = (version: number, n: string, o = ""): FolioRowResource => ({
  id: "00000000-0000-4000-8000-000000000001",
  number: 1,
  position: 1,
  version,
  cells: { n, o },
  createdAt: "",
  updatedAt: "",
});

/**
 * The row sheet, whose row reloads live under the person typing (#Q6263).
 */
describe("FolioTableRowSheet", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (props: Partial<FolioTableRowSheetProps> = {}) => {
    const app = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha = app;
    app.inject(I18n);
    app.inject(RememberI18n);
    await app.start();
    await app.inject(I18nProvider).setLang("en");
    const writes: Array<[number, string, string]> = [];
    const drafts: Array<[string, string | undefined]> = [];
    let answer: FolioCellWrite = "written";
    const draw = (over: Partial<FolioTableRowSheetProps> = {}) => (
      <AlephaContext.Provider value={app}>
        <FolioTableRowSheet
          columns={columns}
          row={rowAt(0, "One")}
          readOnly={false}
          onClose={() => {}}
          onWriteCell={async (row, columnId, text) => {
            writes.push([row.version, columnId, text]);
            return answer;
          }}
          onDraft={(columnId, text) => drafts.push([columnId, text])}
          {...props}
          {...over}
        />
      </AlephaContext.Provider>
    );
    const view = render(draw());
    return {
      writes,
      drafts,
      answer: (next: FolioCellWrite) => {
        answer = next;
      },
      reload: (over: Partial<FolioTableRowSheetProps>) =>
        view.rerender(draw(over)),
    };
  };

  const field = (name: string) =>
    screen.getByRole("textbox", { name }) as HTMLInputElement;

  const type = (name: string, text: string) =>
    fireEvent.change(field(name), { target: { value: text } });

  it("keeps what is typed when its row changes elsewhere, and writes it against the version that was read", async () => {
    const { writes, reload } = await mount();
    type("Name", "Theirs");
    reload({ row: rowAt(1, "Mine") });
    expect(field("Name").value).toBe("Theirs");
    await act(async () => fireEvent.blur(field("Name")));
    expect(writes).toEqual([[0, "n", "Theirs"]]);
  });

  it("keeps a field being typed in when another field's write moves the version", async () => {
    const { writes, drafts, reload } = await mount();
    type("Name", "Two");
    await act(async () => fireEvent.blur(field("Name")));
    type("Note", "half ty");
    reload({ row: rowAt(1, "Two") });
    expect(field("Name").value).toBe("Two");
    expect(field("Note").value).toBe("half ty");
    expect(writes).toEqual([[0, "n", "Two"]]);
    expect(drafts.at(-1)).toEqual(["o", "half ty"]);
  });

  it("follows the row in a field nobody is typing in, and never writes it", async () => {
    const { writes, reload } = await mount();
    fireEvent.focus(field("Name"));
    reload({ row: rowAt(1, "Mine") });
    expect(field("Name").value).toBe("Mine");
    await act(async () => fireEvent.blur(field("Name")));
    expect(writes).toEqual([]);
  });

  it("shows a refused value marked, and writes it again on Enter, not on leaving", async () => {
    const { writes, reload } = await mount();
    reload({
      row: rowAt(1, "Mine"),
      conflicts: [{ rowNumber: 1, columnId: "n", value: "Theirs" }],
    });
    expect(field("Name").value).toBe("Theirs");
    expect(screen.getByText(/This row changed elsewhere/)).toBeTruthy();
    await act(async () => fireEvent.blur(field("Name")));
    expect(writes).toEqual([]);
    await act(async () => fireEvent.keyDown(field("Name"), { key: "Enter" }));
    expect(writes).toEqual([[1, "n", "Theirs"]]);
  });

  it("writes a pick made in a refused select", async () => {
    const { writes } = await mount({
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
      row: { ...rowAt(1, ""), cells: { s: "a" } },
      conflicts: [{ rowNumber: 1, columnId: "s", value: "Ana" }],
    });
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "Ben" }));
    await waitFor(() => expect(writes).toEqual([[1, "s", "Ben"]]));
  });

  it("tries a failed write again when the field is left again", async () => {
    const { writes, drafts, answer } = await mount();
    answer("failed");
    type("Name", "Two");
    await act(async () => fireEvent.blur(field("Name")));
    // Not saved, so still to report if the row goes.
    expect(drafts.at(-1)).toEqual(["n", "Two"]);
    answer("written");
    await act(async () => fireEvent.blur(field("Name")));
    await act(async () => fireEvent.blur(field("Name")));
    expect(writes).toEqual([
      [0, "n", "Two"],
      [0, "n", "Two"],
    ]);
  });

  it("shows the value as stored once a write lands", async () => {
    const number: FolioColumnResource = { ...columns[0], type: "number" };
    const { reload } = await mount({
      columns: [number],
      row: { ...rowAt(0, ""), cells: { n: 1 } },
    });
    type("Name", "1.0");
    await act(async () => fireEvent.blur(field("Name")));
    reload({ row: { ...rowAt(1, ""), cells: { n: 1 } } });
    expect(field("Name").value).toBe("1");
  });

  it("sends the old value put back before the first write is answered", async () => {
    const answers: Array<(result: FolioCellWrite) => void> = [];
    const sent: string[] = [];
    await mount({
      onWriteCell: (_row, _columnId, text) => {
        sent.push(text);
        return new Promise((resolve) => answers.push(resolve));
      },
    });
    type("Name", "Two");
    await act(async () => fireEvent.keyDown(field("Name"), { key: "Enter" }));
    type("Name", "One");
    await act(async () => fireEvent.blur(field("Name")));
    expect(sent).toEqual(["Two", "One"]);
    await act(async () => answers.forEach((resolve) => resolve("written")));
  });

  it("shows a refused checkbox as it was ticked, and writes that again", async () => {
    const { writes } = await mount({
      columns: [{ ...columns[0], type: "checkbox" }],
      row: { ...rowAt(1, ""), cells: { n: false } },
      conflicts: [{ rowNumber: 1, columnId: "n", value: "true" }],
    });
    const box = screen.getByRole("checkbox", { name: "Name" });
    expect(box.getAttribute("aria-checked")).toBe("true");
    await act(async () => fireEvent.click(box));
    expect(writes).toEqual([[1, "n", "true"]]);
  });
});
