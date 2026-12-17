import { $inject, Alepha } from "alepha";
import { describe, it } from "vitest";

import { ProjectEventCatalog } from "../src/api/services/ProjectEventCatalog.ts";

class SampleEvents {
  protected readonly catalog = $inject(ProjectEventCatalog);

  constructor() {
    this.catalog.register({
      name: "deploy.failed",
      label: "Deploy failed",
      badge: { tone: "error", label: "Deploy failed" },
      resource: "apps",
      subject: "deployment",
      fields: {},
      permission: "app:read",
      message: () => ({ title: "Failed", text: "It failed." }),
    });

    this.catalog.register({
      name: "quest.created",
      label: "Quest created",
      resource: "quests",
      subject: "quest",
      fields: {},
      permission: "quest:read",
      message: () => ({ title: "Created", text: "It was created." }),
    });
  }
}

describe("ProjectEventCatalog", () => {
  it("keeps an optional email badge on a registered definition and accepts definitions without one", ({
    expect,
  }) => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } });
    alepha.inject(SampleEvents);
    const catalog = alepha.inject(ProjectEventCatalog);

    expect(catalog.get("deploy.failed").badge).toEqual({
      tone: "error",
      label: "Deploy failed",
    });
    expect(catalog.get("quest.created").badge).toBeUndefined();
  });
});
