import { I18n } from "@lore/core/web";
import { fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { expectAccessible } from "alepha/testing/react";
import { afterEach, describe, expect, it } from "vitest";

import type { FolioColumnResource } from "../../../../../../api/schemas/folioColumnResourceSchema.ts";
import type { FolioRowResource } from "../../../../../../api/schemas/folioRowResourceSchema.ts";
import { RememberI18n } from "../../../../services/RememberI18n.ts";
import FolioTableList, { type FolioTableListProps } from "./FolioTableList.tsx";

const columns: FolioColumnResource[] = [
  { id: "q", position: 0, name: "Quest", type: "reference", options: {} },
  { id: "t", position: 1, name: "Criterion", type: "text", options: {} },
  { id: "c", position: 2, name: "Done", type: "checkbox", options: {} },
  { id: "n", position: 3, name: "Note", type: "text", options: {} },
];

const row = (number: number, cells: FolioRowResource["cells"]) =>
  ({
    id: `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`,
    number,
    position: number,
    version: 0,
    cells,
    createdAt: "",
    updatedAt: "",
  }) as FolioRowResource;

describe("FolioTableList", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (props: Partial<FolioTableListProps> = {}) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(RememberI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    const opened: number[] = [];
    let added = 0;
    const view = render(
      <AlephaContext.Provider value={alepha}>
        <FolioTableList
          columns={columns}
          rows={[
            row(1, { q: "#Q12", t: "Transactions", c: false, n: null }),
            row(2, { q: null, t: null, c: true, n: "later" }),
          ]}
          writing={false}
          onOpenRow={(it) => opened.push(it.number)}
          onAddRow={() => {
            added += 1;
          }}
          renderReference={(code) => <a href="/q">{code}</a>}
          {...props}
        />
      </AlephaContext.Provider>,
    );
    return { view, opened, added: () => added };
  };

  it("names a row by its first text column, with its other cells under it", async () => {
    await mount();
    const [first, second] = screen.getAllByRole("listitem");
    expect(first.textContent).toBe("TransactionsDone No#Q12");
    // Without a name, the row is called by its number.
    expect(second.textContent).toBe("Row 2Done YesNote later");
  });

  it("opens a row, and leaves a reference its own link", async () => {
    const { opened } = await mount();
    fireEvent.click(screen.getByRole("button", { name: "Transactions" }));
    fireEvent.click(screen.getByRole("link", { name: "#Q12" }));
    expect(opened).toEqual([1]);
  });

  it("adds a row", async () => {
    const { added } = await mount();
    fireEvent.click(screen.getByRole("button", { name: "Add row" }));
    expect(added()).toBe(1);
  });

  it("offers no row to a reader, and is accessible", async () => {
    const { view } = await mount({ onAddRow: undefined });
    expect(screen.queryByRole("button", { name: "Add row" })).toBeNull();
    await expectAccessible(view.container);
  });
});
