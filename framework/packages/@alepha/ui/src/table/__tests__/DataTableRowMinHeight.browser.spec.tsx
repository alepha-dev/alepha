import { render, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { DataTable } from "../DataTable.tsx";

interface Row {
  id: number;
  title: string;
}

const columns = {
  title: { label: "Title", cell: (r: Row) => r.title },
};

const sampleRows: Row[] = [
  { id: 1, title: "Alpha" },
  { id: 2, title: "Beta" },
];

describe("DataTable rowMinHeight and loading skeleton rows", () => {
  const apps: Alepha[] = [];

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    while (apps.length > 0) {
      await apps.pop()?.stop();
    }
  });

  const mount = async (props: {
    data?: Row[];
    loading?: boolean;
    density?: "normal" | "compact";
    rowMinHeight?: number | string;
  }) => {
    const alepha = Alepha.create()
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    apps.push(alepha);
    await alepha.start();
    return render(
      <AlephaContext.Provider value={alepha}>
        <DataTable<Row>
          data={props.data ?? sampleRows}
          loading={props.loading}
          density={props.density}
          rowMinHeight={props.rowMinHeight}
          columns={columns}
        />
      </AlephaContext.Provider>,
    );
  };

  it("applies a default 42px height floor to body data rows", async ({
    expect,
  }) => {
    const { container } = await mount({ data: sampleRows });

    await waitFor(() => {
      const rows = container.querySelectorAll("tbody tr[data-row-key]");
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect((row as HTMLElement).style.height).toBe("42px");
      }
    });
  });

  it("renders 3 loading skeleton rows with the default 42px height floor", async ({
    expect,
  }) => {
    const { container } = await mount({ data: [], loading: true });

    await waitFor(() => {
      const rows = container.querySelectorAll("tbody tr");
      expect(rows).toHaveLength(3);
      for (const row of rows) {
        expect((row as HTMLElement).style.height).toBe("42px");
        expect(row.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(1);
      }
    });
  });

  it("allows overriding rowMinHeight with a number, a CSS string, or disabling with 0", async ({
    expect,
  }) => {
    const numeric = await mount({ data: sampleRows, rowMinHeight: 56 });
    await waitFor(() => {
      const rows = numeric.container.querySelectorAll("tbody tr[data-row-key]");
      expect(rows).toHaveLength(2);
      expect((rows[0] as HTMLElement).style.height).toBe("56px");
    });
    numeric.unmount();

    const cssLength = await mount({
      data: [],
      loading: true,
      rowMinHeight: "3rem",
    });
    await waitFor(() => {
      const rows = cssLength.container.querySelectorAll("tbody tr");
      expect(rows).toHaveLength(3);
      for (const row of rows) {
        expect((row as HTMLElement).style.height).toBe("3rem");
      }
    });
    cssLength.unmount();

    const disabled = await mount({ data: sampleRows, rowMinHeight: 0 });
    await waitFor(() => {
      const rows = disabled.container.querySelectorAll(
        "tbody tr[data-row-key]",
      );
      expect(rows).toHaveLength(2);
      expect((rows[0] as HTMLElement).style.height).toBe("");
    });
  });

  it("leaves compact tables without the 42px floor unless rowMinHeight is explicitly passed", async ({
    expect,
  }) => {
    const compactDefault = await mount({
      data: sampleRows,
      density: "compact",
    });
    await waitFor(() => {
      const rows = compactDefault.container.querySelectorAll(
        "tbody tr[data-row-key]",
      );
      expect(rows).toHaveLength(2);
      expect((rows[0] as HTMLElement).style.height).toBe("");
    });
    compactDefault.unmount();

    const compactExplicit = await mount({
      data: sampleRows,
      density: "compact",
      rowMinHeight: 36,
    });
    await waitFor(() => {
      const rows = compactExplicit.container.querySelectorAll(
        "tbody tr[data-row-key]",
      );
      expect(rows).toHaveLength(2);
      expect((rows[0] as HTMLElement).style.height).toBe("36px");
    });
  });

  it("leaves the empty-state row without a rowMinHeight inline height", async ({
    expect,
  }) => {
    const { container } = await mount({ data: [], loading: false });

    await waitFor(() => {
      const rows = container.querySelectorAll("tbody tr");
      expect(rows).toHaveLength(1);
      expect((rows[0] as HTMLElement).style.height).toBe("");
    });
  });
});
