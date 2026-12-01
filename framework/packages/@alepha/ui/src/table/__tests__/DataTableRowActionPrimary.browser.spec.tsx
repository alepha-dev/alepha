import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { Eye, Pencil } from "lucide-react";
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
 * A row action marked `primary` is a small labelled button before the
 * three-dots menu, and leaves that menu.
 */
describe("DataTable (primary row action)", () => {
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

  it("draws the primary action as a labelled button before the menu", async () => {
    const reviewed: string[] = [];
    let rowClicks = 0;
    await mount(
      <DataTable<Row>
        data={[{ id: 1, title: "Alpha" }]}
        columns={columns}
        onRowClick={() => {
          rowClicks += 1;
        }}
        rowActions={(row) => [
          {
            label: "Review",
            icon: Eye,
            primary: true,
            onClick: () => reviewed.push(row.title),
          },
          { label: "Archive", onClick: () => {} },
        ]}
      />,
    );

    const button = screen.getByRole("button", { name: "Review" });
    expect(button.textContent).toBe("Review");
    expect(button.querySelector("svg")).not.toBeNull();
    const trigger = screen.getByRole("button", { name: "Open row actions" });
    // Before the kebab, in the same cell.
    expect(
      button.compareDocumentPosition(trigger) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    fireEvent.click(button);
    expect(reviewed).toEqual(["Alpha"]);
    // The action cell keeps its clicks to itself.
    expect(rowClicks).toBe(0);

    fireEvent.click(trigger);
    const items = await waitFor(() => {
      const found = document.querySelectorAll('[role="menuitem"]');
      expect(found.length).toBeGreaterThan(0);
      return Array.from(found).map((item) => item.textContent);
    });
    expect(items).toEqual(["Archive"]);
  });

  it("draws no menu when the primary action is the only one", async () => {
    await mount(
      <DataTable<Row>
        data={[{ id: 1, title: "Alpha" }]}
        columns={columns}
        rowActions={() => [
          { label: "Review", primary: true, onClick: () => {} },
        ]}
      />,
    );
    expect(screen.getByRole("button", { name: "Review" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Open row actions" }),
    ).toBeNull();
  });

  it("keeps the label of a primary action among inline icon buttons", async () => {
    await mount(
      <DataTable<Row>
        data={[{ id: 1, title: "Alpha" }]}
        columns={columns}
        rowActionsDisplay="inline"
        rowActions={() => [
          { label: "Review", primary: true, onClick: () => {} },
          { label: "Edit", icon: Pencil, onClick: () => {} },
        ]}
      />,
    );
    expect(screen.getByRole("button", { name: "Review" }).textContent).toBe(
      "Review",
    );
    // The other action stays an icon button named by its tooltip.
    expect(screen.getByRole("button", { name: "Edit" }).textContent).toBe("");
  });
});
