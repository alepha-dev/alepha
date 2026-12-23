import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { Plus, Rocket } from "lucide-react";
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
 * The toolbar `actions` slot has two forms. A secondary action is a ghost
 * icon whose label lives in a tooltip, the form of every list's create `+`
 * (#Q6231); a `primary` one is a solid button that shows its label, for a
 * main action such as a deploy or an upload.
 */
describe("DataTable (toolbar actions)", () => {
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
    return render(
      <AlephaContext.Provider value={alepha}>{ui}</AlephaContext.Provider>,
    );
  };

  it("renders a primary action as a solid button carrying its label", async () => {
    let clicks = 0;
    await mount(
      <DataTable<Row>
        data={[{ id: 1, title: "Alpha" }]}
        columns={columns}
        actions={[
          {
            icon: Rocket,
            label: "Deploy",
            primary: true,
            onClick: () => {
              clicks += 1;
            },
          },
        ]}
      />,
    );

    await waitFor(() => expect(screen.getByText("Alpha")).toBeTruthy());

    const button = screen.getByRole("button", { name: "Deploy" });
    // The label is in the button, not only in a tooltip that opens later.
    expect(button.textContent).toBe("Deploy");
    // Solid, not ghost: the primary surface is the whole point.
    expect(button.className).toContain("bg-primary");

    fireEvent.click(button);
    expect(clicks).toBe(1);
  });

  it("draws a create action as an icon-only ghost button", async () => {
    await mount(
      <DataTable<Row>
        data={[{ id: 1, title: "Alpha" }]}
        columns={columns}
        actions={[{ icon: Plus, label: "New", onClick: () => {} }]}
      />,
    );

    await waitFor(() => expect(screen.getByText("Alpha")).toBeTruthy());

    // Named through `aria-label`, with no visible text of its own.
    const button = screen.getByRole("button", { name: "New" });
    expect(button.textContent).toBe("");
    expect(button.className).not.toContain("bg-primary");
  });

  it("renders both forms side by side, in declaration order", async () => {
    await mount(
      <DataTable<Row>
        data={[{ id: 1, title: "Alpha" }]}
        columns={columns}
        actions={[
          { icon: Rocket, label: "Deploy", primary: true, onClick: () => {} },
          { icon: Plus, label: "New", onClick: () => {} },
        ]}
      />,
    );

    await waitFor(() => expect(screen.getByText("Alpha")).toBeTruthy());

    const primary = screen.getByRole("button", { name: "Deploy" });
    const secondary = screen.getByRole("button", { name: "New" });
    expect(
      primary.compareDocumentPosition(secondary) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
