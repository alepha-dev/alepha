import { projectFixture } from "@lore/core/testing";
import { ProjectShellRegistry, visibleSettingsTabs } from "@lore/core/web";
import { Alepha } from "alepha";
import { AlephaReactRouter } from "alepha/react/router";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";

/**
 * Settings > Quests' tabs (#Q6488): Quests, Kanban, Areas, Tags, Feedback,
 * then Requirements while its option is on (#Q4259), under the section gated
 * on the `plan` capability.
 */
describe("Settings > Quests' tabs", () => {
  let alepha: Alepha;
  let shell: ProjectShellRegistry;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", SERVER_PORT: 0 },
    });
    alepha.with(AlephaReactRouter);
    bootLore(alepha, ["web"]);
    bootLore(alepha, ["routes"]);
    shell = alepha.inject(ProjectShellRegistry);
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const questsTabs = (over: Parameters<typeof projectFixture>[0]) => {
    const quests = shell.settingsSections().find((it) => it.key === "quests")!;
    return visibleSettingsTabs(quests, projectFixture(over)).map(
      (tab) => tab.route,
    );
  };

  it("lists the tabs in order, Requirements last while its option is on", ({
    expect,
  }) => {
    const tabs = [
      "projectSettingsWork",
      "projectSettingsBoard",
      "projectSettingsAreas",
      "projectSettingsTagColors",
      "projectSettingsFeedback",
    ];

    expect(questsTabs({ capabilities: ["plan"] })).toEqual([
      ...tabs,
      "projectSettingsRequirements",
    ]);
    expect(
      questsTabs({
        capabilities: ["plan"],
        options: { plan: { requirements: false } },
      }),
    ).toEqual(tabs);
    expect(questsTabs({ capabilities: ["remember"] })).toEqual([]);
  });

  it("lists Feedback only while Feedback or Errors has a section to show", ({
    expect,
  }) => {
    const inboxOff = { plan: { feedback: false } };

    expect(
      questsTabs({ capabilities: ["plan"], options: inboxOff }),
    ).not.toContain("projectSettingsFeedback");
    expect(
      questsTabs({ capabilities: ["plan", "ship"], options: inboxOff }),
    ).toContain("projectSettingsFeedback");
    // A reader who may not triage has no Feedback section, nor Ship's here.
    expect(
      questsTabs({ capabilities: ["plan"], permissions: ["project:read"] }),
    ).not.toContain("projectSettingsFeedback");
  });

  it("lists Areas only for a reader who may read them", ({ expect }) => {
    expect(
      questsTabs({ capabilities: ["plan"], permissions: ["project:read"] }),
    ).not.toContain("projectSettingsAreas");
  });

  it("lights Areas on an area's page, and Feedback on the old addresses", ({
    expect,
  }) => {
    const lit = (route: string) => shell.findSettingsTab(route)?.tab.route;

    expect(lit("projectSettingsArea")).toBe("projectSettingsAreas");
    expect(lit("projectSettingsEntries")).toBe("projectSettingsFeedback");
    expect(lit("projectSettingsErrors")).toBe("projectSettingsFeedback");
    expect(shell.findSettingsTab("projectSettingsWork")?.section.key).toBe(
      "quests",
    );
  });
});
