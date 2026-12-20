import { BuiltinBotRegistry } from "@lore/core/api";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { LoreCoreApi } from "../src/api/index.ts";

/**
 * The built-in bot registry (#E240): `lore` and `job` pre-registered, the
 * modules' own added at boot, every handle reserved, a prompt's bot resolved
 * to a job-mode bot, and a project's override read through the port Chat
 * fills.
 */
describe("BuiltinBotRegistry", () => {
  let alepha: Alepha;
  let registry: BuiltinBotRegistry;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(LoreCoreApi);
    await alepha.start();
    registry = alepha.inject(BuiltinBotRegistry);
  });

  afterEach(async () => {
    await alepha.stop();
  });

  it("pre-registers lore (interactive) and job (job-mode, needing prompts)", ({
    expect,
  }) => {
    expect(registry.handles()).toEqual(["lore", "job"]);
    expect(registry.get("lore")?.mode).toBe("interactive");
    expect(registry.get("job")).toMatchObject({
      mode: "job",
      icon: "square-terminal",
      tone: "muted",
      needs: { capability: "prompts" },
    });
    expect(registry.isJobBot("job")).toBe(true);
    expect(registry.isJobBot("lore")).toBe(false);
  });

  it("registers a module's bot once, with a valid handle", ({ expect }) => {
    registry.register({
      handle: "reviewer",
      name: "Reviewer",
      icon: "eye",
      mode: "job",
    });
    expect(registry.handles()).toContain("reviewer");
    expect(registry.all().map((bot) => bot.handle)).toEqual([
      "lore",
      "job",
      "reviewer",
    ]);
    expect(() =>
      registry.register({
        handle: "reviewer",
        name: "Again",
        icon: "eye",
        mode: "job",
      }),
    ).toThrow(/twice/);
    expect(() =>
      registry.register({
        handle: "Not A Handle",
        name: "Bad",
        icon: "bot",
        mode: "job",
      }),
    ).toThrow(/handle/);
  });

  it("answers job for a prompt naming no bot, an unknown one or an interactive one", ({
    expect,
  }) => {
    registry.register({
      handle: "reviewer",
      name: "Reviewer",
      icon: "eye",
      mode: "job",
    });
    expect(registry.jobBotOf("reviewer")).toBe("reviewer");
    expect(registry.jobBotOf(undefined)).toBe("job");
    expect(registry.jobBotOf("nobody")).toBe("job");
    expect(registry.jobBotOf("lore")).toBe("job");
  });

  it("folds a project's override over the registry's playbook and tools", async ({
    expect,
  }) => {
    registry.register({
      handle: "reviewer",
      name: "Reviewer",
      icon: "eye",
      mode: "job",
      defaultPlaybook: "Review carefully.",
      defaultTools: ["quest_get"],
    });
    expect(await registry.settingsOf(1, "reviewer")).toMatchObject({
      playbook: "Review carefully.",
      tools: ["quest_get"],
    });

    registry.registerOverrides(async (projectId, handle) =>
      projectId === 1 && handle === "reviewer"
        ? { model: "opus", playbook: "Be terse.", tools: [] }
        : undefined,
    );
    expect(await registry.settingsOf(1, "reviewer")).toMatchObject({
      model: "opus",
      playbook: "Be terse.",
      tools: ["quest_get"],
    });
    expect((await registry.settingsOf(2, "reviewer"))?.playbook).toBe(
      "Review carefully.",
    );
    expect(await registry.settingsOf(1, "nobody")).toBeUndefined();
    expect(() => registry.registerOverrides(async () => undefined)).toThrow(
      /registered/,
    );
  });
});
