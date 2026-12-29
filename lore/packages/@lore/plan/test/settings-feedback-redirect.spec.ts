import { projectFixture } from "@lore/core/testing";
import { currentProjectAtom, SettingsEntriesRegistry } from "@lore/core/web";
import { Alepha } from "alepha";
import { AlephaReact } from "alepha/react";
import { AlephaReactRouter, Redirection } from "alepha/react/router";
import { describe, it } from "vitest";

import { WorkRouter } from "../src/web/app/WorkRouter.ts";

type Loader = (ctx: { url: URL }) => Promise<void>;

/**
 * Settings > Quests > Feedback holds what modules register, and its tab goes
 * with the last section a reader may see. A held link to it then opens the
 * Quests tab: the page would be empty (#Q6488).
 */
describe("Settings > Quests > Feedback without a section", () => {
  const open = async (visible: boolean) => {
    const alepha = Alepha.create().with(AlephaReact).with(AlephaReactRouter);
    const router = alepha.inject(WorkRouter);
    alepha.inject(SettingsEntriesRegistry).register({
      key: "probe",
      order: 1,
      visible: () => visible,
      component: () => null,
    });
    alepha.store.set(currentProjectAtom, projectFixture({ capabilities: [] }));
    const loader = router.projectSettingsFeedback.options.loader as Loader;
    return loader({
      url: new URL("http://lore.test/acme/settings/work/feedback"),
    }).catch((error: unknown) => error);
  };

  it("opens the Quests tab", async ({ expect }) => {
    const answer = await open(false);
    expect(answer).toBeInstanceOf(Redirection);
    expect((answer as Redirection).data.redirect).toBe("/acme/settings/work");
  });

  it("stays with one", async ({ expect }) => {
    expect(await open(true)).toBeUndefined();
  });
});
