import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha } from "alepha";
import type {
  AdminAnalyticsViewQuery,
  AdminAnalyticsViewResult,
  AdminDatasetDescriptor,
  AnalyticsTabResource,
} from "alepha/api/analytics";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { $dictionary, AlephaReactI18n } from "alepha/react/i18n";
import { $page } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { DialogProvider } from "../../core/useDialog.tsx";
import { AdminAnalytics } from "../AdminAnalytics.tsx";
import type {
  AnalyticsTabsTransport,
  AnalyticsTransport,
} from "../analytics/analyticsTypes.ts";

/**
 * No admin API: the page is given its own transport below.
 */
class Links extends LinkProvider {
  override client(): any {
    return {};
  }
}

/**
 * The address the page lives at. It is rendered by hand below, with its
 * transport.
 */
class Pages {
  analytics = $page({
    path: "/admin/analytics",
    component: () => <div />,
  });
}

class Names {
  en = $dictionary({
    lang: "en",
    lazy: async () => ({
      default: {
        "analytics.visits.metrics.views": "Pages opened",
        "analytics.visits.values.device.mobile": "Phone",
      },
    }),
  });
}

const dataset = (
  name: string,
  view: Partial<NonNullable<AdminDatasetDescriptor["view"]>> | null,
): AdminDatasetDescriptor => ({
  name,
  index: "device",
  dimensions: { type: "object", properties: {} },
  measures: { type: "object", properties: {} },
  folds: {},
  resolution: "1h",
  retention: [],
  view: view && {
    title: name,
    metrics: [
      {
        key: "views",
        label: "Views",
        format: "number",
        rank: "volume",
        rate: false,
      },
      {
        key: "refused",
        label: "Refused",
        format: "percent",
        rank: "count",
        rate: true,
      },
    ],
    dimensions: [
      { key: "device", label: "Device", table: false },
      { key: "country", label: "Country", format: "country", table: false },
    ],
    top: "device",
    ...view,
  },
});

/**
 * The saved tabs of a server, for someone who may change them.
 */
const savedTabs = (tabs: AnalyticsTabResource[]) => {
  const store = { tabs };
  const transport: Required<AnalyticsTabsTransport> = {
    list: async () => store.tabs,
    save: async (tab, id) => {
      const saved = { filters: {}, ...tab, id: id ?? "new" };
      store.tabs = [...store.tabs.filter((it) => it.id !== saved.id), saved];
      return saved;
    },
    remove: async (id) => {
      store.tabs = store.tabs.filter((it) => it.id !== id);
    },
  };
  return { store, transport };
};

const FRENCH: AnalyticsTabResource = {
  id: "t1",
  name: "French refusals",
  dataset: "visits",
  metric: "refused",
  dimension: "device",
  filters: { country: "FR" },
};

const BUCKETS = ["2026-12-21", "2026-12-22", "2026-12-23"];

/**
 * Answers every read with figures that carry the metric asked for, and keeps
 * what was asked.
 */
class Api implements AnalyticsTransport {
  public id = "test";
  public tabs?: AnalyticsTabsTransport;
  public datasets: AdminDatasetDescriptor[];
  public asked: { dataset: string; body: AdminAnalyticsViewQuery }[] = [];
  public result: Partial<AdminAnalyticsViewResult> = {};

  constructor(datasets: AdminDatasetDescriptor[]) {
    this.datasets = datasets;
  }

  public listDatasets = async () => this.datasets;

  public readView = async (
    name: string,
    body: AdminAnalyticsViewQuery,
  ): Promise<AdminAnalyticsViewResult> => {
    this.asked.push({ dataset: name, body });
    return {
      buckets: BUCKETS,
      partial: "2026-12-23",
      missing: [],
      compared: true,
      estimated: false,
      metrics: (body.metrics ?? []).map((key) => ({
        key,
        value: key === "refused" ? 0.042 : 12480,
        change: key === "refused" ? -0.021 : 0.12,
      })),
      series: body.series
        ? { metric: body.series, values: [1, 2, 3], previous: [3, 2, 1] }
        : undefined,
      lists: (body.lists ?? []).map((list) => ({
        by: list.by,
        metric: list.metric,
        size: list.by === "device" ? 12 : 2,
        more: false,
        total: 100,
        rows:
          list.by === "device"
            ? [
                { key: "mobile", label: "mobile", value: 60, count: 7 },
                { key: "$1", label: "$1", value: 30, count: 3 },
                ...(list.limit > 8
                  ? [{ key: "tv", label: "tv", value: 1, count: 1 }]
                  : []),
              ]
            : [
                { key: "FR", label: "FR", value: 90, count: 9 },
                { key: null, label: null, value: 10, count: 1 },
              ],
      })),
      filters: [],
      ...this.result,
    };
  };
}

describe("AdminAnalytics", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const show = async (transport: AnalyticsTransport, search = "") => {
    window.history.replaceState({}, "", `/admin/analytics${search}`);
    document.body.innerHTML = '<div id="root"></div>';
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with({ provide: LinkProvider, use: Links })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(Pages)
      .with(Names);
    await alepha.start();
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <AdminAnalytics transport={transport} />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
  };

  it("says the datasets could not be loaded when the list fails", async () => {
    const api = new Api([]);
    api.listDatasets = async () => {
      throw new Error("500 Internal Server Error");
    };
    await show(api);
    await screen.findByText("The analytics datasets could not be loaded.");
  });

  it("shows a card per dataset in the declared order, none for a hidden one", async () => {
    const api = new Api([
      dataset("later", { title: "Later" }),
      dataset("hidden", null),
      dataset("visits", { title: "Visitors", unit: "people", order: 1 }),
    ]);
    await show(api);

    const card = await screen.findByTestId("analytics-card-visits");
    await within(card).findByText("12,480");
    within(card).getByText("people");
    within(card).getByText("+12%");
    // The catalogue names the value, and a stored `$1` stays as it is.
    within(card).getByText("Phone");
    within(card).getByText("$1");
    expect(card.getAttribute("href")).toBe("/admin/analytics?view=visits");

    expect(
      screen.getAllByTestId(/^analytics-card-/).map((it) => it.dataset.testid),
    ).toEqual(["analytics-card-visits", "analytics-card-later"]);
    expect(api.asked.map((it) => it.body.range)).toEqual(["7d", "7d"]);
  });

  it("keeps the other cards when one dataset cannot be read", async () => {
    const api = new Api([dataset("visits", {}), dataset("broken", {})]);
    const read = api.readView;
    api.readView = (name, body) =>
      name === "broken"
        ? Promise.reject(new Error("no such table"))
        : read(name, body);
    await show(api);
    await within(await screen.findByTestId("analytics-card-broken")).findByText(
      "The figures could not be read.",
    );
    await within(screen.getByTestId("analytics-card-visits")).findByText(
      "12,480",
    );
  });

  it("shows the alert with how many values it holds for", async () => {
    const api = new Api([
      dataset("probes", { alert: { by: "device", label: "down", ok: "Up" } }),
    ]);
    api.result = { alert: { count: 2, values: [] } };
    await show(api);
    await screen.findByText("2 down");
  });

  it("charts the metric picked and ranks the values by it", async () => {
    const api = new Api([dataset("visits", {})]);
    await show(api, "?view=visits");
    await screen.findByText("Pages opened per day", { selector: "h2" });

    fireEvent.click(screen.getByRole("button", { name: /^Refused/ }));
    await screen.findByText("Refused per day", { selector: "h2" });
    expect(window.location.search).toContain("metric=refused");
    expect(api.asked.at(-1)?.body).toMatchObject({
      metrics: ["views", "refused"],
      series: "refused",
      lists: [
        { by: "device", metric: "refused", limit: 8 },
        { by: "country", metric: "refused", limit: 8 },
      ],
    });
    // Ranked by how many, so how many leads and the share follows.
    const row = screen.getByRole("button", { name: /^Phone/ });
    expect(row.textContent).toBe("Phone76,000%");
  });

  it("keeps one value on a click, says so, and lets go of it", async () => {
    const api = new Api([dataset("visits", {})]);
    await show(api, "?view=visits");
    fireEvent.click(await screen.findByRole("button", { name: /^France/ }));

    const chip = await screen.findByRole("button", {
      name: "Remove the filter Country: France",
    });
    await waitFor(() =>
      expect(api.asked.at(-1)?.body.where).toEqual({ country: ["FR"] }),
    );
    // The value may name a person: never in the address.
    expect(window.location.search).not.toContain("FR");

    fireEvent.click(chip);
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /^Remove the filter/ }),
      ).toBeNull(),
    );
  });

  it("offers no filter on the rows that hold no value", async () => {
    await show(new Api([dataset("visits", {})]), "?view=visits");
    const row = await screen.findByRole<HTMLButtonElement>("button", {
      name: /^Not recorded/,
    });
    expect(row.disabled).toBe(true);
  });

  it("reads every value of a list only once asked", async () => {
    const api = new Api([dataset("visits", {})]);
    await show(api, "?view=visits");
    const all = await screen.findByRole("button", { name: "Show all 12" });
    expect(api.asked).toHaveLength(1);
    fireEvent.click(all);
    await screen.findByRole("button", { name: /^tv/ });
    expect(api.asked.at(-1)?.body.lists).toEqual([
      { by: "device", metric: "views", limit: 1000 },
    ]);
  });

  it("marks the days nothing was recorded, and compares nothing", async () => {
    const api = new Api([dataset("probes", {})]);
    api.result = {
      missing: ["2026-12-21", "2026-12-22"],
      compared: false,
      metrics: [{ key: "views", value: null, change: null }],
      series: { metric: "views", values: [null, null, 3] },
    };
    await show(api, "?view=probes");
    const hole = await screen.findByTestId("analytics-hole");
    expect(hole.textContent).toBe("No dataDec 21 - Dec 22");
    expect(screen.queryByText("Previous")).toBeNull();
  });

  it("lists every metric and the state of each value of a table dimension", async () => {
    const api = new Api([
      dataset("probes", {
        dimensions: [{ key: "device", label: "Monitor", table: true }],
        alert: { by: "device", label: "down", ok: "Up" },
      }),
    ]);
    api.result = {
      alert: {
        count: 1,
        values: [
          { key: "mobile", label: "mobile", value: 0, firing: true },
          { key: "$1", label: "$1", value: 1, firing: false },
        ],
      },
    };
    await show(api, "?view=probes");
    const region = await screen.findByRole("region", { name: "Monitor" });
    const rows = within(region).getAllByRole("row").slice(1);
    expect(rows[0].textContent).toContain("mobiledown60No data");
    expect(rows[1].textContent).toContain("$1Up30No data");
    expect(api.asked[0].body.lists).toEqual([
      {
        by: "device",
        metric: "views",
        metrics: ["refused"],
        trend: true,
        limit: 100,
      },
    ]);
  });

  it("answers the sentence written in Explore, and starts from what is on screen", async () => {
    const api = new Api([
      dataset("orders", { title: "Orders" }),
      dataset("visits", { title: "Visitors" }),
    ]);
    await show(api, "?view=visits&metric=refused");
    const explore = await screen.findByRole("link", { name: "Explore" });
    expect(explore.getAttribute("href")).toBe(
      "/admin/analytics?view=explore&dataset=visits&metric=refused",
    );
    cleanup();

    await show(api, "?view=explore&metric=refused&dataset=visits");
    await screen.findByText("Refused by device", { selector: "h2" });
    screen.getByRole("button", { name: "Dataset: Visitors" });
    expect(api.asked.at(-1)).toEqual({
      dataset: "visits",
      body: {
        range: "7d",
        where: undefined,
        lists: [
          {
            by: "device",
            metric: "refused",
            trend: true,
            narrow: true,
            limit: 25,
          },
        ],
      },
    });
  });

  it("reads an unknown question as the first there is", async () => {
    const api = new Api([
      dataset("empty", { dimensions: [] }),
      dataset("visits", {}),
    ]);
    await show(api, "?view=explore&dataset=gone&metric=gone&by=gone");
    await screen.findByText("Pages opened by device", { selector: "h2" });
    expect(api.asked.at(-1)?.dataset).toBe("visits");
  });

  it("filters a question on a value searched by the name shown", async () => {
    const api = new Api([dataset("visits", {})]);
    await show(api, "?view=explore");
    fireEvent.click(await screen.findByRole("button", { name: "Filter" }));
    fireEvent.click(await screen.findByRole("button", { name: "Country" }));
    const search = await screen.findByRole("searchbox", { name: "Search" });
    await waitFor(() => expect(document.activeElement).toBe(search));
    fireEvent.change(search, { target: { value: "fran" } });
    fireEvent.click(await screen.findByRole("button", { name: "France" }));

    await screen.findByRole("button", {
      name: "Remove the filter Country: France",
    });
    await waitFor(() =>
      expect(api.asked.at(-1)?.body.where).toEqual({ country: ["FR"] }),
    );
  });

  it("saves a question as a tab, under the name given", async () => {
    const api = new Api([dataset("visits", {})]);
    const { store, transport } = savedTabs([]);
    api.tabs = transport;
    await show(api, "?view=explore&metric=refused");
    fireEvent.click(await screen.findByRole("button", { name: "Save as tab" }));
    const name = await screen.findByRole("textbox");
    expect((name as HTMLInputElement).value).toBe("Refused by device");
    fireEvent.change(name, { target: { value: "Refusals" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    const tab = await screen.findByRole("link", { name: "Refusals" });
    expect(tab.getAttribute("href")).toBe("/admin/analytics?view=tab%3Anew");
    expect(store.tabs).toEqual([
      {
        id: "new",
        name: "Refusals",
        dataset: "visits",
        metric: "refused",
        dimension: "device",
        filters: {},
      },
    ]);
  });

  it("asks a saved question over the page's period, and saves it again once changed", async () => {
    const api = new Api([dataset("visits", {})]);
    const { store, transport } = savedTabs([FRENCH]);
    api.tabs = transport;
    await show(api, "?view=tab%3At1&range=30d");
    await screen.findByText("Refused by device", { selector: "h2" });
    expect(api.asked.find((it) => it.body.lists)?.body).toMatchObject({
      range: "30d",
      where: { country: ["FR"] },
    });
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();

    fireEvent.click(
      await screen.findByRole("button", { name: /^Remove the filter Country/ }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    await waitFor(() => expect(store.tabs[0].filters).toEqual({}));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull(),
    );
    expect(store.tabs[0].name).toBe("French refusals");
  });

  it("says a tab reads something gone, and deletes it once confirmed", async () => {
    const api = new Api([dataset("visits", {})]);
    const { store, transport } = savedTabs([{ ...FRENCH, metric: "gone" }]);
    api.tabs = transport;
    await show(api, "?view=tab%3At1");
    await screen.findByText(
      "This tab reads something this app no longer measures.",
    );
    expect(api.asked).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Delete tab" }));
    const dialog = await screen.findByRole("alertdialog");
    within(dialog).getByText('Delete "French refusals" for everyone?');
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete tab" }));

    await waitFor(() => expect(store.tabs).toEqual([]));
    await waitFor(() =>
      expect(
        screen.queryByRole("link", { name: "French refusals" }),
      ).toBeNull(),
    );
  });

  it("offers no way to save or delete a tab to someone who may only read", async () => {
    const api = new Api([dataset("visits", {})]);
    api.tabs = { list: async () => [FRENCH] };
    await show(api, "?view=tab%3At1");
    await screen.findByText("Refused by device", { selector: "h2" });
    fireEvent.click(
      await screen.findByRole("button", { name: /^Remove the filter Country/ }),
    );
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete tab" })).toBeNull();
    cleanup();

    // Without the module, the same page has no tab of anyone's.
    delete api.tabs;
    await show(api, "?view=explore");
    await screen.findByText("Pages opened by device", { selector: "h2" });
    expect(screen.queryByRole("button", { name: "Save as tab" })).toBeNull();
  });
});
