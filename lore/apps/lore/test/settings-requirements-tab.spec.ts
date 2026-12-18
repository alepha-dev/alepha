import { projectFixture } from "@lore/core/testing";
import { ProjectShellRegistry, visibleSettingsTabs } from "@lore/core/web";
import { Alepha } from "alepha";
import { AlephaReactRouter } from "alepha/react/router";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";

/**
 * Settings > Quests' Quests and Requirements tabs (#Q4259, #Q5574, #Q5612):
 * "Block a release on a failing Must" sits on its own tab listed only while
 * the Requirements option is on, under the Quests sidebar section gated on
 * the `plan` capability.
 */
describe("Settings > Quests > Quests & Requirements", () => {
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

  const questsTabs = (requirements: boolean, plan = true) => {
    const quests = shell.settingsSections().find((it) => it.key === "quests")!;
    return visibleSettingsTabs(
      quests,
      projectFixture({
        capabilities: plan ? ["plan"] : ["remember"],
        options: plan ? { plan: { requirements } } : {},
      }),
    ).map((tab) => tab.route);
  };

  it("lists Requirements under Quests while Requirements is on, and hides it while off", ({
    expect,
  }) => {
    expect(
      shell.settingsSections().find((it) => it.key === "plan"),
    ).toBeUndefined();
    expect(questsTabs(true)).toContain("projectSettingsRequirements");
    expect(questsTabs(false)).not.toContain("projectSettingsRequirements");
    expect(questsTabs(false)).toContain("projectSettingsWork");
    expect(questsTabs(false, false)).toEqual([]);
  });

  it("places Quests in its own section and routes legacy Areas, Board, Tags, Entries, Feedback, and Errors to it (#Q5501, #Q5574, #Q5612)", ({
    expect,
  }) => {
    const work = shell.findSettingsTab("projectSettingsWork");
    expect(work?.section.key).toBe("quests");
    expect(work?.section.labelKey).toBe("project.settings.nav.quests");
    expect(work?.tab.labelKey).toBe("project.settings.tab.quests");
    expect(questsTabs(false)).not.toContain("projectSettingsAreas");
    expect(questsTabs(false)).not.toContain("projectSettingsBoard");
    expect(questsTabs(false)).not.toContain("projectSettingsTagColors");
    expect(questsTabs(false)).not.toContain("projectSettingsEntries");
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
