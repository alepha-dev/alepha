import { ProjectShellRegistry } from "@lore/core/web";
import { Alepha } from "alepha";
import { AlephaReactRouter } from "alepha/react/router";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";

/**
 * Settings > Bots is not Chat's (#Q5697): its section names no capability,
 * and its tab asks a member's `project:read`, so a project with Chat off
 * still lists its bots once it can run one.
 */
describe("Settings > Bots gate", () => {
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

  it("names no capability and requires project:read", ({ expect }) => {
    const section = shell.settingsSections().find((it) => it.key === "bots");
    expect(section).toBeDefined();
    expect(section?.capability).toBeUndefined();
    const found = shell.findSettingsTab("projectSettingsBots");
    expect(found?.tab.requires).toBe("project:read");
  });
});
