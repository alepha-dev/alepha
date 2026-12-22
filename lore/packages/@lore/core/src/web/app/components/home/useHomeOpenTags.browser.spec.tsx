import { cleanup, renderHook } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import type { CapabilityKey } from "../../../../api/schemas/capabilityKeySchema.ts";
import { projectFixture } from "../../../../testing/projectFixture.ts";
import { I18n } from "../../services/I18n.ts";
import { useHomeOpenTags } from "./useHomeOpenTags.ts";

describe("useHomeOpenTags", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const jobsTag = async (keys: CapabilityKey[]) => {
    const app = Alepha.create().with(AlephaReact).with(AlephaReactI18n);
    alepha = app;
    app.inject(I18n);
    await app.start();
    const { result } = renderHook(
      () =>
        useHomeOpenTags(
          new Map([
            [1, { runningJobs: 2, epics: 0, projectErrors: 0, feedback: 0 }],
          ]),
        ),
      {
        wrapper: ({ children }) => (
          <AlephaContext.Provider value={app}>
            {children}
          </AlephaContext.Provider>
        ),
      },
    );
    const project = projectFixture({
      id: 1,
      capabilities: keys,
    });
    return result.current(project as never).find((it) => it.kind === "jobs");
  };

  it("counts a project's running jobs, and leads to them", async () => {
    expect(await jobsTag(["prompts"])).toMatchObject({
      count: 2,
      label: "2 running jobs",
      route: "projectSettingsPromptJobs",
    });
  });

  it("has no jobs figure where Prompts is off", async () => {
    expect(await jobsTag([])).toBeUndefined();
  });
});
