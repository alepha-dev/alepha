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

  it("should run Hosts and Ranks full width", ({ expect }) => {
    expect(shell.findSettingsTab("projectSettingsHosts")?.tab.fullWidth).toBe(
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
      // #Q4053 widened it alongside Ranks; it keeps the column (#Q4118).
      "projectSettingsMembers",
      "projectSettingsQuality",
    ]) {
      const found = shell.findSettingsTab(route);
      expect(found, route).toBeDefined();
      expect(found?.tab.fullWidth, route).toBeUndefined();
    }
  });

  it("should expose a dedicated Hosts section with Hosts, Accounts and Bots tabs", ({
    expect,
  }) => {
    // #Q4935: Hosts, Accounts and Bots (chat agents) sit together under Settings > Hosts.
    const hostsSection = shell
      .settingsSections()
      .find((section) => section.key === "hosts");
    expect(hostsSection).toBeDefined();
    expect(hostsSection?.labelKey).toBe("project.settings.nav.hosts");
    expect(hostsSection?.tabs.map((tab) => tab.route)).toEqual([
      "projectSettingsHosts",
      "projectSettingsMachines",
      "projectSettingsAccounts",
      "projectSettingsChatAgents",
    ]);

    const accounts = shell.findSettingsTab("projectSettingsAccounts");
    expect(accounts?.section.key).toBe("hosts");
    expect(accounts?.tab.requires).toBe("account:read");
    expect(accounts?.tab.fullWidth).toBe(true);

    const bots = shell.findSettingsTab("projectSettingsChatAgents");
    expect(bots?.section.key).toBe("hosts");
    expect(bots?.tab.labelKey).toBe("project.settings.tab.chatAgents");
    expect(bots?.tab.capability).toBe("chat");
    expect(bots?.tab.requires).toBe("chat:read");

    const general = shell
      .settingsSections()
      .find((section) => section.key === "general");
    expect(general?.tabs.map((tab) => tab.route)).not.toContain(
      "projectSettingsHosts",
    );
    expect(general?.tabs.map((tab) => tab.route)).not.toContain(
      "projectSettingsAccounts",
    );

    const members = shell
      .settingsSections()
      .find((section) => section.key === "members");
    expect(members?.tabs.map((tab) => tab.route)).not.toContain(
      "projectSettingsChatAgents",
    );

    expect(
      shell.settingsSections().some((section) => section.key === "chat"),
    ).toBe(false);
  });
});
