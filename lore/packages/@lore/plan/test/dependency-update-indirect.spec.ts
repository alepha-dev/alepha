import { describe, it } from "vitest";

import { dependencyUpdatePromptText } from "../src/api/prompts/dependencyUpdatePrompt.ts";

/**
 * An indirect dependency stays at the version the lockfile first resolved
 * until something resolves it again: the fix it needs may already be inside
 * the range that asks for it (#Q5913).
 */
describe("dependency-update refreshes the indirect dependencies (#Q5913)", () => {
  it("re-resolves them inside their ranges, in the lockfile only", ({
    expect,
  }) => {
    expect(dependencyUpdatePromptText).toContain(
      "Refresh the indirect dependencies",
    );
    expect(dependencyUpdatePromptText).toContain("`yarn up -R '*'`");
    expect(dependencyUpdatePromptText).toContain(
      "no `resolutions` or `overrides` entry added",
    );
  });

  it("gives the indirect refresh up before a direct update when the checks break", ({
    expect,
  }) => {
    expect(dependencyUpdatePromptText).toContain(
      "set the indirect refresh aside first",
    );
  });
});
