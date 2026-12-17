import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { setupJsdomMocks } from "alepha/testing/react";
import { Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { DataTable } from "../DataTable.tsx";
import type {
  ColumnDef,
  DataTableFilterFields,
  DataTablePreset,
} from "../dataTableTypes.ts";

interface Item {
  id: number;
  status: "open" | "done";
  title: string;
  progress: string;
  release?: string;
  reviews?: number;
  updatedAt: string;
  group: string;
}

const ITEMS: Item[] = [
  {
    id: 1,
    status: "open",
    title: "Native Git on VPS",
    progress: "1 done · 4 open",
    release: "1.3.0",
    reviews: 2,
    updatedAt: "2m ago",
    group: "Core",
  },
  {
    id: 2,
    status: "done",
    title: "Decompose fat controllers",
    progress: "11 done",
    release: undefined,
    reviews: undefined,
    updatedAt: "10m ago",
    group: "Core",
  },
  {
    id: 3,
    status: "open",
    title: "Alepha abstractions",
    progress: "5 open",
    release: "1.4.0",
    reviews: 1,
    updatedAt: "4m ago",
    group: "Framework",
  },
];

const COLUMNS: Record<string, ColumnDef<Item>> = {
  status: {
    label: "Status",
    sortable: true,
    mobile: "badge",
    cell: (row) => <span data-testid={`status-${row.id}`}>{row.status}</span>,
  },
  title: {
    label: "Title",
    sortable: true,
    mobile: "title",
    className: "w-full max-w-0",
    cell: (row) => <span>{row.title}</span>,
  },
  progress: {
    label: "Progress",
    mobile: "body",
    cell: (row) => (
      <span data-testid={`progress-${row.id}`}>{row.progress}</span>
    ),
  },
  release: {
    label: "Release",
    mobile: "badge",
    cell: (row) => row.release ?? null,
  },
  reviews: {
    label: "Reviews",
    sortable: true,
    mobile: "detail",
    cell: (row) => (row.reviews != null ? String(row.reviews) : "-"),
  },
  updatedAt: {
    label: "Updated",
    sortable: true,
    mobile: "meta",
    cell: (row) => <span>{row.updatedAt}</span>,
  },
  hiddenCol: {
    label: "Secret",
    mobile: "hidden",
    cell: () => "HIDDEN_VALUE",
  },
};

const filterFields = {
  status: {
    schema: z.array(z.enum(["open", "done"])),
    label: "Status",
  },
} satisfies DataTableFilterFields;

const presets: DataTablePreset<typeof filterFields>[] = [
  { key: "open", label: "Open", count: 2, values: { status: ["open"] } },
  { key: "done", label: "Done", values: { status: ["done"] } },
];

const stubMobileMedia = (mobile: boolean) => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: mobile,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
};

describe("DataTable (mobile Semantic Feed List)", () => {
  const originalMatchMedia = window.matchMedia;
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
    window.localStorage.clear();
  });

  const mount = async (ui: ReactNode) => {
    alepha = Alepha.create().with(AlephaReact).with(AlephaReactI18n);
    await alepha.start();
    return render(
      <AlephaContext.Provider value={alepha}>{ui}</AlephaContext.Provider>,
    );
  };

  it("renders a Semantic Feed List without a <table> on mobile and respects column roles", async () => {
    stubMobileMedia(true);
    const clicked: number[] = [];

    const { container } = await mount(
      <DataTable<Item>
        data={ITEMS}
        columns={COLUMNS}
        onRowClick={(row) => clicked.push(row.id)}
        rowActions={(row) => [
          {
            label: "Delete",
            icon: Trash2,
            destructive: true,
            onClick: () => {},
          },
        ]}
      />,
    );

    await waitFor(() =>
      expect(screen.getByText("Native Git on VPS")).toBeTruthy(),
    );
    expect(
      container.querySelector('[data-slot="data-table-mobile-list"]'),
    ).toBeTruthy();
    expect(container.querySelector("table")).toBeNull();
    // Hidden mobile column is omitted.
    expect(screen.queryByText("HIDDEN_VALUE")).toBeNull();
    // Body, badges, meta and labeled non-empty details render.
    expect(screen.getByTestId("progress-1").textContent).toBe(
      "1 done · 4 open",
    );
    expect(screen.getByText("1.3.0")).toBeTruthy();
    expect(screen.getByText("2m ago")).toBeTruthy();
    // Row 2 has "-" for reviews so its detail entry is omitted (only 2 rows show "Reviews").
    expect(screen.getAllByText("Reviews")).toHaveLength(2);
    // Column picker is hidden in mobile feed mode.
    expect(screen.queryByRole("button", { name: "Toggle columns" })).toBeNull();

    // Tapping a row triggers onRowClick.
    fireEvent.click(screen.getByText("Native Git on VPS"));
    expect(clicked).toEqual([1]);
  });

  it("keeps the horizontal <table> when mobileLayout='table' is passed", async () => {
    stubMobileMedia(true);
    const { container } = await mount(
      <DataTable<Item> data={ITEMS} columns={COLUMNS} mobileLayout="table" />,
    );

    await waitFor(() =>
      expect(screen.getByText("Native Git on VPS")).toBeTruthy(),
    );
    expect(container.querySelector("table")).toBeTruthy();
    expect(
      container.querySelector('[data-slot="data-table-mobile-list"]'),
    ).toBeNull();
  });

  it("supports presets as a scrollable strip on mobile and filters rows on tap", async () => {
    stubMobileMedia(true);
    const { container } = await mount(
      <DataTable<Item, typeof filterFields>
        data={ITEMS}
        columns={COLUMNS}
        filters={{
          fields: filterFields,
          presets: { items: presets },
        }}
        filter={(item, values) =>
          !values.status?.length || values.status.includes(item.status)
        }
      />,
    );

    await waitFor(() =>
      expect(
        container.querySelector('[data-slot="data-table-presets"]'),
      ).toBeTruthy(),
    );

    const openBtn = container.querySelector(
      '[data-preset="open"]',
    ) as HTMLButtonElement;
    expect(openBtn).toBeTruthy();
    expect(
      openBtn.querySelector('[data-slot="data-table-preset-count"]')
        ?.textContent,
    ).toBe("2");

    fireEvent.click(openBtn);
    await waitFor(() =>
      expect(screen.queryByText("Decompose fat controllers")).toBeNull(),
    );
    expect(screen.getByText("Native Git on VPS")).toBeTruthy();
    expect(openBtn.getAttribute("aria-pressed")).toBe("true");
  });

  it("exposes an auto-synthesized sort menu on mobile and sorts rows", async () => {
    stubMobileMedia(true);
    const { container } = await mount(
      <DataTable<Item> data={ITEMS} columns={COLUMNS} />,
    );

    await waitFor(() =>
      expect(screen.getByText("Native Git on VPS")).toBeTruthy(),
    );

    const sortTrigger = container.querySelector(
      '[data-slot="data-table-mobile-sort"]',
    ) as HTMLButtonElement;
    expect(sortTrigger).toBeTruthy();
    fireEvent.click(sortTrigger);

    const titleOption = await screen.findByRole("menuitem", { name: "Title" });
    fireEvent.click(titleOption);

    await waitFor(() => {
      const titles = [
        ...container.querySelectorAll('[data-slot="data-table-mobile-row"]'),
      ].map((el) => el.textContent ?? "");
      expect(titles[0]).toContain("Alepha abstractions");
      expect(titles[1]).toContain("Decompose fat controllers");
      expect(titles[2]).toContain("Native Git on VPS");
    });
  });

  it("hides row checkboxes until selection mode is toggled, then supports bulk selection", async () => {
    stubMobileMedia(true);
    const deleted: number[] = [];

    const { container } = await mount(
      <DataTable<Item>
        data={ITEMS}
        columns={COLUMNS}
        bulkActions={[
          {
            label: "Delete",
            icon: Trash2,
            destructive: true,
            onClick: (rows, ctx) => {
              deleted.push(...rows.map((r) => r.id));
              ctx.clearSelection();
            },
          },
        ]}
      />,
    );

    await waitFor(() =>
      expect(screen.getByText("Native Git on VPS")).toBeTruthy(),
    );
    // No checkboxes cluttering rows at rest.
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);

    // Enter selection mode via toolbar toggle.
    const toggle = container.querySelector(
      '[data-slot="data-table-select-toggle"]',
    ) as HTMLButtonElement;
    fireEvent.click(toggle);

    await waitFor(() =>
      expect(
        container.querySelector('[data-slot="data-table-mobile-select-bar"]'),
      ).toBeTruthy(),
    );
    expect(screen.getAllByRole("checkbox").length).toBeGreaterThanOrEqual(4);

    // Tapping a row in selection mode selects it.
    fireEvent.click(screen.getByText("Native Git on VPS"));
    await waitFor(() =>
      expect(screen.getAllByText("1 selected").length).toBeGreaterThan(0),
    );

    // Clicking Done exits selection mode and clears selection.
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(screen.queryAllByRole("checkbox")).toHaveLength(0),
    );
  });

  it("renders collapsible groups and supports renderMobileRow escape hatch", async () => {
    stubMobileMedia(true);
    const { container } = await mount(
      <DataTable<Item>
        data={ITEMS}
        columns={COLUMNS}
        groupBy={{ key: (row) => row.group }}
        renderMobileRow={(row) => (
          <div data-testid={`custom-${row.id}`}>Custom: {row.title}</div>
        )}
      />,
    );

    await waitFor(() =>
      expect(screen.getByTestId("custom-1").textContent).toBe(
        "Custom: Native Git on VPS",
      ),
    );
    const coreGroup = container.querySelector(
      '[data-group="Core"]',
    ) as HTMLButtonElement;
    expect(coreGroup).toBeTruthy();
    fireEvent.click(coreGroup);
    await waitFor(() => expect(screen.queryByTestId("custom-1")).toBeNull());
    expect(screen.getByTestId("custom-3")).toBeTruthy();
  });
});
