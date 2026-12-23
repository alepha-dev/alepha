import { TooltipProvider } from "@alepha/ui";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactForm } from "alepha/react/form";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { MapPin, Tag } from "lucide-react";
import { describe, it, vi } from "vitest";

import type { ReportsUrl } from "../../../../../api/schemas/reportsUrlSchema.ts";
import { ReportsTabRegistry } from "../../../registries/ReportsTabRegistry.ts";
import { I18n } from "../../../services/I18n.ts";
import { ReportsUrlQuery } from "../../../services/ReportsUrlQuery.ts";
import ReportsToolbar from "./ReportsToolbar.tsx";

/**
 * The bar of the Reports page (#Q5973).
 */
/**
 * The tabs of this spec are no page of the app.
 */
class StillRouter extends ReactRouter<object> {
  public override async push(): Promise<void> {}
}

describe("ReportsToolbar", () => {
  const setup = async (route: string, url: ReportsUrl = {}) => {
    const alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactForm)
      .with({ provide: ReactRouter, use: StillRouter })
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(ReportsUrlQuery);
    const registry = alepha.inject(ReportsTabRegistry);
    registry.registerFilter({
      key: "area",
      labelKey: "Area",
      emptyKey: "All areas",
      icon: MapPin,
      useOptions: () => [{ value: "core", label: "core" }],
    });
    registry.registerFilter({
      key: "tag",
      labelKey: "Tag",
      emptyKey: "All tags",
      icon: Tag,
      useOptions: () => [{ value: "bug", label: "bug" }],
    });
    registry.register({
      route: "flow",
      labelKey: "Flow",
      order: 1,
      filters: ["period", "compare", "area", "tag"],
    });
    registry.register({
      route: "level",
      labelKey: "Level",
      order: 2,
      filters: ["period"],
    });
    await alepha.start();

    const onWrite = vi.fn();
    const view = render(
      <AlephaContext.Provider value={alepha}>
        <TooltipProvider>
          <ReportsToolbar route={route} url={url} onWrite={onWrite} />
        </TooltipProvider>
      </AlephaContext.Provider>,
    );
    return { view, onWrite };
  };

  it("offers the tab's filters in the Filter menu, and draws none that is empty", async ({
    expect,
  }) => {
    const { view } = await setup("flow");

    expect(view.getByText("Last 30 days")).toBeDefined();
    expect(view.container.querySelector("[data-filter]")).toBeNull();

    fireEvent.keyDown(view.getByRole("button", { name: "Filter" }), {
      key: "ArrowDown",
    });
    const items = await view.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Arealist",
      "Taglist",
    ]);

    // Named by what an empty one shows until a value is picked.
    fireEvent.click(items[0]!);
    expect(await view.findByText("All areas")).toBeDefined();
  });

  it("draws no filter a tab does not honour, disabled or not", async ({
    expect,
  }) => {
    const { view } = await setup("level", { area: "core" });

    expect(view.container.querySelector("[data-filter]")).toBeNull();
    expect(view.queryByRole("button", { name: "Filter" })).toBeNull();
    expect(view.queryByRole("switch")).toBeNull();
  });

  it("shows a filter the link carries", async ({ expect }) => {
    const { view } = await setup("flow", { tag: "bug" });

    await waitFor(() =>
      expect(view.container.querySelector('[data-filter="tag"]')).toBeTruthy(),
    );
  });

  it("compares from the start, and writes only switching it off", async ({
    expect,
  }) => {
    const { view, onWrite } = await setup("flow", { area: "core" });
    const compare = view.getByRole("switch");
    expect(compare.getAttribute("aria-checked")).toBe("true");
    expect(onWrite).not.toHaveBeenCalled();

    fireEvent.click(compare);

    await waitFor(() =>
      expect(onWrite).toHaveBeenCalledWith({ area: "core", compare: "false" }),
    );
  });
});
