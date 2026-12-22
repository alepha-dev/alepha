import { describe, expect, it } from "vitest";

import { folioInspectorTabs } from "./folioInspectorTabs.ts";

const ids = (type?: Parameters<typeof folioInspectorTabs>[0]) =>
  folioInspectorTabs(type).map((tab) => tab.id);

describe("folioInspectorTabs", () => {
  it("opens on what the folio is made of, where there is such a thing", () => {
    expect(ids()).toEqual(["outline", "history", "links"]);
    expect(ids("file")).toEqual(["info", "history", "links"]);
    expect(ids("table")).toEqual(["history", "links"]);
    expect(ids("calendar")).toEqual(["history", "links"]);
  });
});
