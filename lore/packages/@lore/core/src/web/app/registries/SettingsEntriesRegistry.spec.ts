import { describe, it } from "vitest";

import type { SettingsEntriesProject } from "./SettingsEntriesRegistry.ts";
import { SettingsEntriesRegistry } from "./SettingsEntriesRegistry.ts";

const None = () => null;

const projectWith = (
  capabilities: Array<{ key: string; options?: Record<string, unknown> }>,
  permissions: string[],
) =>
  ({
    id: 7,
    capabilities: capabilities.map((it) => ({
      key: it.key,
      enabled: true,
      options: it.options ?? {},
    })),
    permissions,
  }) as unknown as SettingsEntriesProject;

/**
 * Settings > Quests > Feedback (#Q5174): each module lends its section under
 * its own gate, and the tab is listed while one of them shows.
 */
describe("SettingsEntriesRegistry", () => {
  const registry = () => {
    const entries = new SettingsEntriesRegistry();
    // As Ship and Plan register them, Ship's first to prove the order.
    entries.register({
      key: "errors",
      order: 20,
      visible: (project) =>
        !!project?.capabilities.some((c) => c.key === "ship"),
      component: None,
    });
    entries.register({
      key: "feedback",
      order: 10,
      visible: (project) => !!project?.permissions?.includes("feedback:triage"),
      component: None,
    });
    return entries;
  };

  it("lists the sections whose gate opens, in order", ({ expect }) => {
    const keys = (project: SettingsEntriesProject | undefined) =>
      registry()
        .sections(project)
        .map((it) => it.key);
    expect(keys(projectWith([{ key: "ship" }], ["feedback:triage"]))).toEqual([
      "feedback",
      "errors",
    ]);
    expect(keys(projectWith([{ key: "ship" }], []))).toEqual(["errors"]);
    expect(keys(projectWith([], ["feedback:triage"]))).toEqual(["feedback"]);
    expect(keys(projectWith([], []))).toEqual([]);
    expect(keys(undefined)).toEqual([]);
  });

  it("refuses a section registered twice", ({ expect }) => {
    const entries = registry();
    expect(() =>
      entries.register({
        key: "errors",
        order: 30,
        visible: () => true,
        component: None,
      }),
    ).toThrow(/registered twice/);
  });
});
