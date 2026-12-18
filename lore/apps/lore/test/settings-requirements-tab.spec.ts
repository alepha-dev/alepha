import { projectFixture } from "@lore/core/testing";
import { ProjectShellRegistry, visibleSettingsTabs } from "@lore/core/web";
import { Alepha } from "alepha";
import { AlephaReactRouter } from "alepha/react/router";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";

/**
 * Settings > General's Quests and Requirements tabs (#Q4259, #Q5574): "Block a
 * release on a failing Must" sits on its own tab listed only while the
 * Requirements option is on, and Quests (with Entries consolidated into it)
 * lives under General rather than a separate Plan sidebar section.
 */
describe("Settings > General > Quests & Requirements", () => {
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

  const generalTabs = (requirements: boolean, plan = true) => {
    const general = shell
      .settingsSections()
      .find((it) => it.key === "general")!;
    return visibleSettingsTabs(
      general,
      projectFixture({
        capabilities: plan ? ["plan"] : ["remember"],
        options: plan ? { plan: { requirements } } : {},
      }),
    ).map((tab) => tab.route);
  };

  it("lists Requirements under General while Requirements is on, and hides it while off", ({
    expect,
  }) => {
    expect(
      shell.settingsSections().find((it) => it.key === "plan"),
    ).toBeUndefined();
    expect(generalTabs(true)).toContain("projectSettingsRequirements");
    expect(generalTabs(false)).not.toContain("projectSettingsRequirements");
    expect(generalTabs(false)).toContain("projectSettingsWork");
    expect(generalTabs(false, false)).not.toContain("projectSettingsWork");
  });

  it("places Quests under General and routes legacy Areas, Board, Tags, Entries, Feedback, and Errors to it (#Q5501, #Q5574)", ({
    expect,
  }) => {
    const work = shell.findSettingsTab("projectSettingsWork");
    expect(work?.section.key).toBe("general");
    expect(work?.tab.labelKey).toBe("project.settings.tab.quests");
    expect(generalTabs(false)).not.toContain("projectSettingsAreas");
    expect(generalTabs(false)).not.toContain("projectSettingsBoard");
    expect(generalTabs(false)).not.toContain("projectSettingsTagColors");
    expect(generalTabs(false)).not.toContain("projectSettingsEntries");
    for (const legacy of [
      "projectSettingsArea",
      "projectSettingsAreas",
      "projectSettingsBoard",
      "projectSettingsTagColors",
      "projectSettingsEntries",
      "projectSettingsFeedback",
      "projectSettingsErrors",
    ]) {
      expect(shell.findSettingsTab(legacy)?.tab.route).toBe(
        "projectSettingsWork",
      );
    }
  });
});
