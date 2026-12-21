import { ProjectShellRegistry } from "@lore/core/web";
import { Alepha } from "alepha";
import { AlephaReactRouter } from "alepha/react/router";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";

/**
 * Which settings tabs run the body's full width (#Q3658).
 *
 * 51e794e71 widened every settings page to let the Hosts table fill the
 * page. The choice is now each tab's `fullWidth`: this pins the tables
 * that ask for it, and a few pages of setting blocks that must not.
 */
describe("settings tabs fullWidth", () => {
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

  it("should run Machines, Members and Ranks full width", ({ expect }) => {
    expect(
      shell.findSettingsTab("projectSettingsMachines")?.tab.fullWidth,
    ).toBe(true);
    // A table since #Q5904: the column #Q4118 gave back was for its cards.
    expect(shell.findSettingsTab("projectSettingsMembers")?.tab.fullWidth).toBe(
      true,
    );
    expect(shell.findSettingsTab("projectSettingsRanks")?.tab.fullWidth).toBe(
      true,
    );
  });

  it("should keep pages of setting blocks in the centred column", ({
    expect,
  }) => {
    for (const route of [
      "projectSettingsBanner",
      "projectSettingsCapabilities",
      "projectSettingsQuality",
    ]) {
      const found = shell.findSettingsTab(route);
      expect(found, route).toBeDefined();
      expect(found?.tab.fullWidth, route).toBeUndefined();
    }
  });

  it("should expose Settings sections in canonical order with Quests and Bots as their own sections (#Q5500, #Q5612)", ({
    expect,
  }) => {
    const sections = shell.settingsSections();
    const keys = sections.map((section) => section.key);
    expect(keys).toEqual([
      "general",
      "members",
      "pipelines",
      "notifications",
      "quests",
      "prompts",
      "hosts",
      "accounts",
      "bots",
    ]);

    const pipelinesSection = sections.find(
      (section) => section.key === "pipelines",
    );
    expect(pipelinesSection).toBeDefined();
    expect(pipelinesSection?.capability).toBe("build");
    expect(pipelinesSection?.labelKey).toBe("project.settings.nav.pipelines");
    expect(pipelinesSection?.tabs.map((tab) => tab.route)).toEqual([
      "projectSettingsPipelines",
      "projectSettingsPipelineRuns",
      "projectSettingsPipelineOptions",
    ]);
    expect(
      shell.findSettingsTab("projectSettingsPipelines")?.tab.fullWidth,
    ).toBe(true);
    expect(
      shell.findSettingsTab("projectSettingsPipelineRuns")?.tab.fullWidth,
    ).toBe(true);
    expect(
      shell.findSettingsTab("projectSettingsPipelineOptions")?.tab.fullWidth,
    ).toBeUndefined();

    const hostsSection = sections.find((section) => section.key === "hosts");
    expect(hostsSection).toBeDefined();
    expect(hostsSection?.labelKey).toBe("project.settings.nav.hosts");
    expect(hostsSection?.tabs.map((tab) => tab.route)).toEqual([
      "projectSettingsMachines",
    ]);

    const accountsSection = sections.find(
      (section) => section.key === "accounts",
    );
    expect(accountsSection).toBeDefined();
    expect(accountsSection?.labelKey).toBe("project.settings.nav.accounts");
    expect(accountsSection?.tabs.map((tab) => tab.route)).toEqual([
      "projectSettingsAccounts",
    ]);

    const accounts = shell.findSettingsTab("projectSettingsAccounts");
    expect(accounts?.section.key).toBe("accounts");
    expect(accounts?.tab.requires).toBe("account:read");
    expect(accounts?.tab.fullWidth).toBe(true);

    const botsSection = sections.find((section) => section.key === "bots");
    expect(botsSection).toBeDefined();
    // Bots need no Chat since #Q5697.
    expect(botsSection?.capability).toBeUndefined();
    expect(botsSection?.labelKey).toBe("project.settings.nav.bots");
    expect(botsSection?.tabs.map((tab) => tab.route)).toEqual([
      "projectSettingsBots",
    ]);

    const bots = shell.findSettingsTab("projectSettingsBots");
    expect(bots?.section.key).toBe("bots");
    expect(bots?.tab.labelKey).toBe("project.settings.tab.bots");
    expect(bots?.tab.requires).toBe("project:read");
    expect(bots?.tab.fullWidth).toBe(true);
    expect(bots?.tab.available).toBeTypeOf("function");

    const general = sections.find((section) => section.key === "general");
    expect(general?.tabs.map((tab) => tab.route)).not.toContain(
      "projectSettingsMachines",
    );
    expect(general?.tabs.map((tab) => tab.route)).not.toContain(
      "projectSettingsAccounts",
    );
    expect(general?.tabs.map((tab) => tab.route)).not.toContain(
      "projectSettingsWork",
    );
    expect(
      general?.tabs.find((tab) => tab.route === "projectSettingsQuality")
        ?.labelKey,
    ).toBe("project.settings.tab.reports");

    const members = sections.find((section) => section.key === "members");
    expect(members?.tabs.map((tab) => tab.route)).toEqual([
      "projectSettingsMembers",
      "projectSettingsRanks",
    ]);

    expect(
      shell.settingsSections().some((section) => section.key === "chat"),
    ).toBe(false);
  });
});
