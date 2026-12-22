import { projectFixture } from "@lore/core/testing";
import { ProjectShellRegistry } from "@lore/core/web";
import { Alepha } from "alepha";
import { afterEach, describe, expect, it } from "vitest";

import { assistantStatusAtom } from "./assistantOpenAtom.ts";
import { LoreAssistantShell } from "./LoreAssistantShell.ts";

describe("LoreAssistantShell", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
  });

  it("offers New session where a bot answers this reader, and only there", () => {
    const app = Alepha.create({ env: { LOG_LEVEL: "silent" } });
    alepha = app;
    app.inject(LoreAssistantShell);
    const shell = app.inject(ProjectShellRegistry);
    const project = projectFixture({ slug: "acme" }) as any;
    const offered = (status?: object) => {
      app.store.set(assistantStatusAtom, status as any);
      return shell
        .offeredCreates(project, { get: (atom) => app.store.get(atom) as any })
        .map((item) => item.route);
    };
    const answers = { projectId: project.id, enabled: true, allowed: true };

    expect(offered(answers)).toEqual(["projectAgentNew"]);
    expect(offered()).toEqual([]);
    expect(offered({ ...answers, enabled: false })).toEqual([]);
    expect(offered({ ...answers, allowed: false })).toEqual([]);
    expect(offered({ ...answers, projectId: project.id + 1 })).toEqual([]);
    expect(shell.reads()).toContain(assistantStatusAtom);
  });
});
